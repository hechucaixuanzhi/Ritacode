// Windows UI Automation bridge for a single, explicitly requested desktop turn.
// No global input, clipboard, screen capture or app credentials.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

internal static class DesktopTask {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    delegate bool VisitWindow(IntPtr hwnd,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(VisitWindow visit,IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd,uint command);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h,ref Point pt);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rect bounds);
    [StructLayout(LayoutKind.Sequential)] struct Point {public int x,y;}
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
    static bool doubao;
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,IntPtr w,IntPtr l,uint flags,uint timeout,out IntPtr result);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int cmd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint size,time; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Input info);
    static readonly Stopwatch clock=Stopwatch.StartNew();
    static readonly object output=new object();
    static bool finished,sent,restored,session;
    static volatile bool cancelRequested;
    static readonly Mutex sessionLock = new Mutex(false, @"Local\Ritacode-ZCode-Session");
    static int pid;
    static uint inputTick;
    static string stage="BIND";
    static IntPtr window,foreground;
    static AutomationElement root;
    static string prompt,marker;
    const string HomeEdit="向 ZCode 提问，使用 @ 添加上下文，使用 / 选择命令或能力";
    const string FollowEdit="提出后续修改要求";
    static readonly Regex Risk=new Regex(@"^(?:移除|删除附件|取消上传|移除上下文|清空上下文|取消引用|附件|停止|暂停|终止|中断|允许|拒绝|批准|确认执行|同意|审批|授权|继续执行|等待批准|请求权限|正在执行|运行中)");
    static readonly Regex ModelName=new Regex(@"^(GLM-\d{1,2}(?:\.\d{1,2})?(?:-(?:Flash|Turbo|Air|Plus))?)(?:\s*(?:最高|高|中|低|自动|思考|标准))?$",RegexOptions.IgnoreCase);
    sealed class Stop:Exception { public Stop(string code):base(code){} }
    static void Require(bool ok,string code){ if(!ok)throw new Stop(code); }
    static void Emit(string line,bool last){
        lock(output){
            if(finished)return;
            if(last)finished=true;
            Console.WriteLine(line);
            Console.Out.Flush();
        }
    }
    static string Env(string key){ return Environment.GetEnvironmentVariable("RITA_"+key)??""; }
    static bool Matches(string path){
        if(String.IsNullOrEmpty(path))return false;
        foreach(string key in new[]{"EXPECTED_PATH","PHYSICAL_PATH","CHILD_PATH","CHILD_PHYSICAL_PATH"})
            if(String.Equals(path,Env(key),StringComparison.OrdinalIgnoreCase))return true;
        return false;
    }
    static uint LastInput(){
        Input info=new Input{size=8};
        Require(GetLastInputInfo(ref info),"FOCUS");
        return info.time;
    }
    static void Bind(bool passive=false){
        string name=Env("PAGE_NAME");
        doubao=name=="DoubaoWork";
        Require(name=="ZCode" || doubao,"UNSUPPORTED");
        foreach(Process p in Process.GetProcessesByName(name))using(p){
            try{
                IntPtr h=p.MainWindowHandle;
                if(h==IntPtr.Zero || !IsWindowVisible(h) || !Matches(p.MainModule.FileName))continue;
                Require(window==IntPtr.Zero,"AMBIGUOUS");
                window=h;pid=p.Id;
            }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
        }
        Require(window!=IntPtr.Zero,"OFFLINE");
        int count=0;
        Require(EnumWindows(delegate(IntPtr h,IntPtr unused){
            int process;
            if(IsWindowVisible(h) && GetWindow(h,4)==IntPtr.Zero &&
               GetWindowThreadProcessId(h,out process)!=0 && process==pid)count++;
            return true;
        },IntPtr.Zero) && count==1,"AMBIGUOUS");
        foreground=GetForegroundWindow();
        inputTick=LastInput();
        if(!passive)Require(foreground!=IntPtr.Zero,"NOFOCUS");
        // A retry must not adopt an already active user's input as its new baseline.
        if(session && foreground==window)
            Require(unchecked((uint)Environment.TickCount-inputTick)>=1500,"TAKEOVER");
        if(!passive && IsIconic(window)){
            const uint keep=0x1|0x2|0x10|0x200;
            Require(foreground!=window && SetWindowPos(window,new IntPtr(1),0,0,0,0,keep),"MINIMIZED");
            restored=true;
            ShowWindow(window,4); // SW_SHOWNOACTIVATE
            Thread.Sleep(850);
        }
        root=AutomationElement.FromHandle(window);
        Require(root!=null && root.Current.ProcessId==pid,"WINDOW");
        if(!passive)Guard(true);
    }
    static bool Owned(){
        int owner;
        return GetWindowThreadProcessId(window,out owner)!=0 && owner==pid && IsWindowVisible(window);
    }
    static void Restore(){
        if(restored && Owned() && !IsIconic(window) && GetForegroundWindow()==foreground &&
           LastInput()==inputTick && GetLastActivePopup(window)==window) ShowWindow(window,7);
    }
    static void Guard(bool write){
        if(session && cancelRequested)throw new Stop("CANCELLED");
        Require(clock.ElapsedMilliseconds<87500,"TIMEOUT");
        Require(Owned() && !IsIconic(window),"WINDOW");
        var popup=GetLastActivePopup(window);
        Require(popup==window || !IsWindowVisible(popup),"POPUP");
        // A mouse move in Ritacode cannot edit the separate background composer.
        // Stop if focus moves, or on any competing input in the target window.
        if(write){
            IntPtr current=GetForegroundWindow();
            if(current==window && inputTick==LastInput())foreground=window;
            Require(!sent && foreground==current,"FOCUS_"+stage);
            Require(foreground!=window || LastInput()==inputTick,"TAKEOVER");
        }
    }
    static Condition Kind(ControlType kind){return new PropertyCondition(AutomationElement.ControlTypeProperty,kind);}
    static Condition Named(ControlType kind,string name){
        return new AndCondition(Kind(kind),new PropertyCondition(AutomationElement.NameProperty,name));
    }
    static bool Visible(AutomationElement e){
        var c=e.Current;
        return c.ProcessId==pid && !c.IsPassword && !c.IsOffscreen;
    }
    static AutomationElement One(AutomationElement scope,Condition filter){
        AutomationElement found=null;
        foreach(AutomationElement el in scope.FindAll(TreeScope.Descendants,filter)){
            if(!Visible(el))continue;
            Require(found==null,"AMBIGUOUS");
            found=el;
        }
        return found;
    }
    static AutomationElement MainArea(){
        var area=One(root,new AndCondition(Kind(ControlType.Group),new OrCondition(
            new PropertyCondition(AutomationElement.NameProperty,"主要"),
            new PropertyCondition(AutomationElement.LocalizedControlTypeProperty,"主要"))));
        Require(area!=null,"PAGE");
        return area;
    }
    static AutomationElement Button(AutomationElement scope,string title){
        return One(scope,Named(ControlType.Button,title));
    }
    static bool InsideDraft(AutomationElement text,AutomationElement edit){
        // Chromium can expose the same draft twice: as the editor's Value and
        // as a descendant Text element. A receipt in the transcript is distinct.
        if(edit==null || Value(edit).Current.Value.TrimEnd('\r','\n')!=prompt)return false;
        for(int i=0;i<12;i++){
            text=TreeWalker.RawViewWalker.GetParent(text);
            if(text==null || text.Current.ProcessId!=pid)return false;
            if(Automation.Compare(text,edit))return true;
        }
        return false;
    }
    static void CheckPage(AutomationElement area,AutomationElement draft=null){
        Require(One(root,new OrCondition(Kind(ControlType.Window),Kind(ControlType.Menu)))==null,"POPUP");
        var items=area.FindAll(TreeScope.Descendants,new OrCondition(Kind(ControlType.Button),Kind(ControlType.Text)));
        Require(items.Count<2000,"PAGE");
        foreach(AutomationElement el in items){
            if(!Visible(el))continue;
            var c=el.Current;
            string s=c.Name.Trim();
            if(Risk.IsMatch(s) && (c.ControlType==ControlType.Button || s.Length<=12))throw new Stop("BUSY");
            if(s.StartsWith(marker,StringComparison.Ordinal) && !InsideDraft(el,draft))throw new Stop("DUPLICATE");
        }
    }
    static ValuePattern Value(AutomationElement edit){
        object obj;
        Require(edit!=null && Visible(edit) && edit.Current.IsEnabled,"EDITOR");
        Require(edit.TryGetCurrentPattern(ValuePattern.Pattern,out obj),"VALUE");
        var value=(ValuePattern)obj;
        Require(!value.Current.IsReadOnly,"READ_ONLY");
        return value;
    }
    static InvokePattern Action(AutomationElement button){
        object obj;
        Require(button!=null && Visible(button) && button.Current.IsEnabled,"BUTTON");
        Require(button.TryGetCurrentPattern(InvokePattern.Pattern,out obj),"INVOKE");
        return (InvokePattern)obj;
    }
    static AutomationElement NewTask(){
        var tasks=One(root,Named(ControlType.Group,"任务"));
        Require(tasks!=null,"TASKS");
        AutomationElement last=null;
        foreach(AutomationElement el in tasks.FindAll(TreeScope.Descendants,new OrCondition(
                Kind(ControlType.List),Named(ControlType.Button,"新建任务")))){
            if(el.Current.ControlType==ControlType.List)break;
            if(Visible(el))last=el;
        }
        Require(last!=null,"NEW_TASK");
        return last;
    }
    // Chromium contenteditable may represent the empty paragraph as a line break.
    static bool Empty(string value){
        return String.IsNullOrEmpty(value) || value=="\n" || value=="\r\n" || value=="\r" || value=="\u200b";
    }
    static void BackFromQuota(){
        if(One(root,Named(ControlType.Text,"GLM Coding Plan 体验卡"))==null ||
            One(root,Named(ControlType.Text,"剩余额度"))==null || Button(root,"模型设置")==null)return;
        var back=root.FindAll(TreeScope.Descendants,Named(ControlType.Button,"返回工作区"));
        Require(back.Count==1 || back.Count==2,"BACK");
        // The narrow footer shortcut can ignore Invoke. Prefer the full
        // navigation row, independent of the accessibility tree order.
        var target=back[0];
        if(back.Count==2 && (target.Current.IsOffscreen ||
              (!back[1].Current.IsOffscreen && back[1].Current.BoundingRectangle.Width>target.Current.BoundingRectangle.Width)))
            target=back[1];
        Require(!target.Current.IsOffscreen && target.Current.IsEnabled && target.Current.ProcessId==pid,"BACK");
        var action=Action(target);
        Guard(true);
        action.Invoke();
        for(int i=0;i<25;i++){
            Thread.Sleep(170);Guard(true);
            if(One(root,new OrCondition(Named(ControlType.Edit,HomeEdit),Named(ControlType.Edit,FollowEdit)))!=null)return;
            // An inactive web view can consume the first navigation event to
            // focus the button. Retry only that same Back control, never Send.
            if(i==10 && One(root,Named(ControlType.Text,"剩余额度"))!=null &&
                 Button(root,"模型设置")!=null && target.Current.Name=="返回工作区" &&
                 target.Current.IsEnabled && !target.Current.IsOffscreen &&
                 target.Current.ProcessId==pid && LastInput()==inputTick){
                Guard(true);
                action.Invoke();
            }
        }
        throw new Stop("BACK");
    }
    static string WindowKey(){return pid+":"+window.ToInt64();}
    static bool ResumeDraft(){return session && Env("DRAFT").Length!=0;}
    static void VerifyDraft(AutomationElement edit){
        Require(Env("DRAFT")==WindowKey() && edit!=null && edit.Current.Name==HomeEdit &&
                Value(edit).Current.Value.TrimEnd('\r','\n')==prompt,"MISMATCH");
    }
    static AutomationElement Prepare(){
        stage="PREPARE";
        // Once a previous attempt touched the editor, never navigate or retype.
        // Only the very same unsent draft (including the turn nonce) is eligible.
        if(ResumeDraft()){
            var staged=One(MainArea(),Kind(ControlType.Edit));
            VerifyDraft(staged);
            return staged;
        }
        BackFromQuota();
        var area=MainArea();
        CheckPage(area);
        var edit=One(area,Kind(ControlType.Edit));
        Require(Empty(Value(edit).Current.Value),"DRAFT");
        if(edit.Current.Name==HomeEdit)return edit;
        Require(edit.Current.Name==FollowEdit,"PAGE");
        var send=Button(area,"发送");
        Require(send==null || !send.Current.IsEnabled,"DRAFT");
        var control=NewTask();
        var create=Action(control);
        Require(Empty(Value(edit).Current.Value),"DRAFT");
        Guard(true);
        create.Invoke();
        long stop=clock.ElapsedMilliseconds+6000;
        bool retried=false;
        do{
            Thread.Sleep(200);
            Guard(true);
            var home=One(root,Named(ControlType.Edit,HomeEdit));
            if(!retried && home==null && clock.ElapsedMilliseconds>=stop-4100 &&
               LastInput()==inputTick && One(root,Named(ControlType.ToolTip,"新建任务"))!=null){
                // The hover tip can absorb navigation. Only use the same empty,
                // unchanged editor; never repeat a submission or edit an old task.
                retried=true;
                var same=One(MainArea(),Named(ControlType.Edit,FollowEdit));
                Require(same!=null && Automation.Compare(edit,same) && Empty(Value(same).Current.Value),"DRAFT");
                Require(Automation.Compare(control,NewTask()) && (send==null || !send.Current.IsEnabled),"NEW_TASK");
                Guard(true);
                create.Invoke();
            }
            if(home!=null && One(root,Named(ControlType.Text,"变更前确认"))!=null){
                Thread.Sleep(550);
                Guard(true);
                home=One(MainArea(),Named(ControlType.Edit,HomeEdit));
                if(home!=null)return home;
            }
        }while(clock.ElapsedMilliseconds<stop);
        throw new Stop("NEW_TASK");
    }
    static string Model(AutomationElement area){
        string result=null;
        foreach(AutomationElement b in area.FindAll(TreeScope.Descendants,Kind(ControlType.Button))){
            if(!Visible(b))continue;
            var match=ModelName.Match(b.Current.Name.Trim());
            if(!match.Success)continue;
            Require(result==null,"MODEL");
            result=match.Groups[1].Value;
        }
        Require(result!=null,"MODEL");
        return result;
    }
    // No activation or clicks during discovery, even when ZCode is minimized.
    static string ReadModel(){
        SetProcessDPIAware();
        Bind(true);
        Require(!doubao,"UNSUPPORTED");
        string result=null;
        foreach(AutomationElement button in root.FindAll(TreeScope.Descendants,Kind(ControlType.Button))){
            var item=button.Current;
            if(item.ProcessId!=pid || item.IsPassword || !item.IsEnabled)continue;
            var match=ModelName.Match(item.Name.Trim());
            if(!match.Success)continue;
            Require(result==null,"MODEL");
            result=match.Groups[1].Value;
        }
        Require(result!=null,"MODEL");
        return result;
    }
    static AutomationElement Composer(AutomationElement area,AutomationElement edit){
        var current=One(area,Kind(ControlType.Edit));
        Require(current!=null && current.Current.Name==HomeEdit && Automation.Compare(current,edit),"EDITOR");
        Require(Button(area,"添加上下文")!=null && Button(area,"切换模式")!=null &&
                One(area,Named(ControlType.Text,"变更前确认"))!=null,"MODE");
        var send=Button(area,"发送");
        Require(send!=null,"SEND");
        return send;
    }
    static void RichText(AutomationElement edit,string expectedName){
        // Some controlled contenteditable fields discard SetValue after rendering.
        // Direct printable characters only to the validated foreground app, never
        // global keystrokes, clipboard or Enter. The send button is separate.
        stage="RICH";
        Guard(true);
        edit.SetFocus();
        Thread.Sleep(200);
        Guard(true);
        Require(GetForegroundWindow()==window,"ACTIVE");
        var value=Value(edit);
        Require(Empty(value.Current.Value),"DRAFT");
        for(int i=0;i<prompt.Length;i++){
            Guard(true);
            Require(edit.Current.Name==expectedName && edit.Current.HasKeyboardFocus,"FOCUSED_EDIT");
            IntPtr result;
            Require(!Char.IsControl(prompt[i]) && SendMessageTimeout(window,0x0102,(IntPtr)(int)prompt[i],new IntPtr(1),2,400,out result)!=IntPtr.Zero,"TEXT");
            if(i==0){
                Thread.Sleep(200);
                Require(value.Current.Value.TrimEnd('\r','\n')==prompt.Substring(0,1),"FIRST_CHAR");
            }
        }
        Thread.Sleep(250);
    }
    static void Submit(AutomationElement edit){
        stage="CHECK";
        var area=MainArea();
        CheckPage(area,ResumeDraft()?edit:null);
        var send=Composer(area,edit);
        Require(Button(area,"选择项目")!=null,"PROJECT");
        string model=Model(area);
        if(session)Require(String.Equals(Env("MODEL"),model,StringComparison.Ordinal),"CHANGED");
        if(ResumeDraft()){
            VerifyDraft(edit);
        }else{
            Require(!send.Current.IsEnabled,"ENABLED");
            var value=Value(edit);
            Require(Empty(value.Current.Value),"DRAFT");
            Guard(true);
            stage="VALUE";
            if(session)Emit("staging "+WindowKey(),false);
            value.SetValue(prompt);
            long ready=clock.ElapsedMilliseconds+900;
            while(!send.Current.IsEnabled && clock.ElapsedMilliseconds<ready){Thread.Sleep(100);Guard(true);}
            if(!send.Current.IsEnabled && Empty(Value(edit).Current.Value))RichText(edit,HomeEdit);
        }
        if(session){
            // ZCode updates the button and the editor's accessibility value on
            // separate ticks. A rich editor can briefly report an older value.
            // Wait for the exact draft, never press Send or append text twice.
            long until=clock.ElapsedMilliseconds+3500;
            while(clock.ElapsedMilliseconds<until){
                Guard(true);
                if(send.Current.IsEnabled && Value(edit).Current.Value.TrimEnd('\r','\n')==prompt)break;
                Thread.Sleep(120);
            }
        }
        area=MainArea();
        if(session)CheckPage(area,edit);
        send=Composer(area,edit);
        Require(Button(area,"选择项目")!=null,"PROJECT");
        Require(Model(area)==model,"MODEL");
        stage="INVOKE";
        Require(Value(edit).Current.Value.TrimEnd('\r','\n')==prompt,"MISMATCH");
        var invoke=Action(send);
        Guard(true);
        Emit("model "+model,false);
        Guard(true);
        sent=true;
        Emit("sent",false);
        invoke.Invoke();
    }
    static string Response(AutomationElement area){
        var items=area.FindAll(TreeScope.Descendants,new OrCondition(Kind(ControlType.Text),Kind(ControlType.Button),Kind(ControlType.Edit)));
        if(items.Count>2000)return null;
        var reply=new StringBuilder();
        bool user=false,userCopy=false,copy=false,up=false;
        foreach(AutomationElement el in items){
            var c=el.Current;
            if(c.ProcessId!=pid || c.IsPassword)continue;
            if(c.ControlType==ControlType.Edit)break; // Never accept editable echoes.
            string text=c.Name;
            if(c.ControlType==ControlType.Text){
                if(text==prompt){
                    Require(!user,"DUPLICATE");
                    user=true;
                }else if(userCopy && !copy && !String.IsNullOrWhiteSpace(text)){
                    if(reply.Length==0 && !text.StartsWith(marker,StringComparison.Ordinal))continue;
                    if(reply.Length>0)reply.Append('\n');
                    reply.Append(text);
                    Require(reply.Length<=65536,"TOO_LONG");
                }
                continue;
            }
            if(!user)continue;
            if(text=="复制"){
                if(reply.Length==0)userCopy=true;
                else copy=true;
            }else if(copy && text=="赞")up=true;
            else if(up && text=="踩")return reply.ToString();
        }
        return null;
    }
    static AutomationElement DBEditor(AutomationElement area){
        var editor=One(area,new AndCondition(Named(ControlType.Group,"doc_editor"),
             new PropertyCondition(AutomationElement.AutomationIdProperty,"input-engine-container")));
        Require(editor!=null,"EDITOR");
        return editor;
    }
    const string Placeholder="发消息或创建任务... / 使用技能 @ 添加资料";
    static AutomationElement DBEmpty(AutomationElement editor){
        Require(Button(editor,"发送")==null && Button(editor,"按需确认")!=null && Button(editor,"自动")!=null &&
            Button(editor,"本地电脑")!=null && Button(editor,"项目")!=null,"MODE");
        var placeholder=One(editor,Named(ControlType.Text,Placeholder));
        Require(placeholder!=null,"DRAFT");
        return placeholder;
    }
    static bool DBHome(AutomationElement area){
        return One(area,Named(ControlType.Text,"豆包工作，让 AI 帮你干活"))!=null;
    }
    static AutomationElement DBPrepare(){
        stage="PREPARE";
        var sub=One(root,Named(ControlType.Document,"订阅"));
        if(sub!=null && One(sub,Named(ControlType.Text,"订阅与额度管理"))!=null){
            var back=Action(Button(sub,"返回"));
            Guard(true);
            back.Invoke();
            Thread.Sleep(950);
        }
        var area=MainArea();
        CheckPage(area);
        var editor=DBEditor(area);
        DBEmpty(editor);
        if(DBHome(area))return editor;
        AutomationElement make=null;
        foreach(AutomationElement b in root.FindAll(TreeScope.Descendants,Kind(ControlType.Button))){
            var c=b.Current;
            if(Visible(b) && c.LocalizedControlType=="按钮" &&
               Regex.IsMatch(c.Name,@"^新工作任务(?:\s+Ctrl\s+N)?$")){
                Require(make==null,"AMBIGUOUS");
                make=b;
            }
        }
        Require(make!=null,"NEW_TASK");
        DBEmpty(editor);
        Guard(true);
        // Doubao exposes a nested draggable region. Use the regular window
        // hit test, then require the new blank home before entering text.
        LocalFocus(make);
        for(int i=0;i<28;i++){
            Thread.Sleep(200);
            Guard(true);
            area=MainArea();
            if(DBHome(area) && Button(area,"按需确认")!=null && Button(area,"自动")!=null){
                // The editor is mounted before the account's mode and model.
                Thread.Sleep(550);
                Guard(true);
                area=MainArea();
                if(DBHome(area))return DBEditor(area);
            }
        }
        throw new Stop("NEW_TASK");
    }
    static void LocalFocus(AutomationElement placeholder){
        var r=placeholder.Current.BoundingRectangle;
        Require(!r.IsEmpty && r.Width>5 && r.Height>5 && Visible(placeholder),"LAYOUT");
        var pt=new Point{x=(int)(r.Left+r.Width/2),y=(int)(r.Top+r.Height/2)};
        Rect box;
        Require(ScreenToClient(window,ref pt) && GetClientRect(window,out box) && pt.x>=0 && pt.y>=0 &&
            pt.x<box.right && pt.y<box.bottom && placeholder.Current.BoundingRectangle==r,"LAYOUT");
        var pos=new IntPtr((pt.y<<16)|(pt.x&65535));
        IntPtr result;
        Guard(true);
        Require(SendMessageTimeout(window,0x201,new IntPtr(1),pos,2,500,out result)!=IntPtr.Zero,"FOCUS");
        Require(SendMessageTimeout(window,0x202,IntPtr.Zero,pos,2,500,out result)!=IntPtr.Zero,"FOCUS");
        Thread.Sleep(210);
        Guard(true);
    }
    static AutomationElement DBSend(AutomationElement editor){
        return One(editor,new AndCondition(Named(ControlType.Button,"发送"),
            new PropertyCondition(AutomationElement.AutomationIdProperty,"flow-end-msg-send")));
    }
    static bool DBMatches(AutomationElement editor,string text){
        var body=new StringBuilder();
        bool after=false;
        foreach(AutomationElement el in editor.FindAll(TreeScope.Descendants,new OrCondition(Kind(ControlType.Text),Kind(ControlType.Button)))){
            var c=el.Current;
            if(c.IsPassword || c.ProcessId!=pid)return false;
            if(c.ControlType==ControlType.Button){
                if(c.AutomationId=="flow-end-msg-send")after=true;
            }else if(after)body.Append(c.Name);
        }
        return body.ToString().Replace('\u00a0',' ')==text.Replace('\u00a0',' ');
    }
    static void DBSubmit(AutomationElement editor){
        stage="INPUT";
        var area=MainArea();
        Require(DBHome(area) && Automation.Compare(DBEditor(area),editor),"PAGE");
        CheckPage(area);
        LocalFocus(DBEmpty(editor));
        DBEmpty(editor);
        for(int i=0;i<prompt.Length;i++){
            Guard(true);
            Require(Visible(editor),"EDITOR");
            IntPtr result;
            Require(!Char.IsControl(prompt[i]) && SendMessageTimeout(window,0x0102,(IntPtr)(int)prompt[i],new IntPtr(1),2,400,out result)!=IntPtr.Zero,"TEXT");
            if(i==0){
                Thread.Sleep(300);
                Require(DBMatches(editor,prompt.Substring(0,1)),"FIRST_CHAR");
            }
        }
        // Doubao's document model renders in batches. Read the complete value
        // twice before invoking the exact, stable send control.
        for(int n=0;n<32;n++){
            Thread.Sleep(160);
            Guard(true);
            if(DBMatches(editor,prompt))break;
        }
        Thread.Sleep(250);
        area=MainArea();
        Require(DBHome(area) && Automation.Compare(DBEditor(area),editor),"PAGE");
        Require(Button(editor,"按需确认")!=null && Button(editor,"自动")!=null,"MODE");
        var send=Action(DBSend(editor));
        Require(DBMatches(editor,prompt),"MISMATCH");
        Guard(true);
        Emit("model 原生自动",false);
        Guard(true);
        sent=true;
        Emit("sent",false);
        send.Invoke();
    }
    static string DBResponse(AutomationElement area){
        var all=area.FindAll(TreeScope.Descendants,new OrCondition(Kind(ControlType.Text),Kind(ControlType.Button),Named(ControlType.Group,"doc_editor")));
        bool user=false,done=false;
        var reply=new StringBuilder();
        foreach(AutomationElement el in all){
            var c=el.Current;
            if(c.ProcessId!=pid || c.IsPassword)continue;
            // The sent prompt is itself a doc_editor. Only the live composer
            // has input-engine-container, and it cannot be part of a reply.
            if(c.ControlType==ControlType.Group && c.AutomationId=="input-engine-container")break;
            string text=c.Name.Trim().Replace('\u00a0',' ');
            if(c.ControlType==ControlType.Text){
                if(text==prompt){Require(!user,"DUPLICATE");user=true;continue;}
                if(user && !done && (reply.Length>0 || text.StartsWith(marker,StringComparison.Ordinal))){
                    if(reply.Length>0)reply.Append('\n');
                    reply.Append(text);
                }
            }else if(reply.Length>0 && text=="朗读")done=true;
        }
        return user && done ? reply.ToString() : null;
    }
    // Never click a generic stop control in an unrelated task. Match both the
    // complete submitted turn (including its nonce) and an empty follow-up box.
    static bool StopOurTurn(){
        if(!session || !sent || !Owned() || IsIconic(window) || GetLastActivePopup(window)!=window)return false;
        try{
            var area=MainArea();
            if(One(area,Named(ControlType.Text,prompt))==null)return false;
            var edit=One(area,Named(ControlType.Edit,FollowEdit));
            if(edit==null || !Empty(Value(edit).Current.Value))return false;
            var stop=One(area,new OrCondition(Named(ControlType.Button,"停止"),
                Named(ControlType.Button,"停止生成"),Named(ControlType.Button,"停止任务")));
            if(stop==null || One(area,Named(ControlType.Text,prompt))==null)return false;
            Action(stop).Invoke();
            return true;
        }catch{return false;}
    }
    static string Run(bool collect){
        prompt=Console.ReadLine();
        Require(!String.IsNullOrEmpty(prompt) && prompt.Length<=32768 && prompt.IndexOf('\0')<0,"INPUT");
        var match=Regex.Match(prompt,@"^RITA-[0-9a-f]{16}(?![A-Za-z0-9])");
        Require(match.Success && prompt.Length>match.Length,"INPUT");
        marker=match.Value;
        if(session){
            var reader=new Thread(new ThreadStart(delegate{
                try{string command=Console.ReadLine();cancelRequested=command==null || command=="stop";}catch{cancelRequested=true;}
            }));
            reader.IsBackground=true;
            reader.Start();
        }
        SetProcessDPIAware();
        Bind();
        if(!collect){
            if(doubao)DBSubmit(DBPrepare());
            else Submit(Prepare());
        }
        string prior=null;
        while(true){
            Thread.Sleep(470);
            Guard(false);
            if(collect && clock.ElapsedMilliseconds>13000)throw new Stop("NO_RECEIPT");
            string result;
            try {result=doubao ? DBResponse(MainArea()): Response(MainArea());}
            catch(Stop err){if(err.Message!="PAGE")throw; prior=null;continue;}
            catch(ElementNotAvailableException){prior=null;continue;}
            if(!String.IsNullOrEmpty(result) && result==prior)return result;
            prior=result;
        }
    }
    [MTAThread]
    public static void Main(string[] args){
        Console.InputEncoding=new UTF8Encoding(false,true);
        Console.OutputEncoding=new UTF8Encoding(false);
        var watchdog=new Thread(new ThreadStart(delegate{
            Thread.Sleep(89500);
            Emit("fail TIMEOUT",true);
            Environment.Exit(0);
        }));
        watchdog.IsBackground=true;
        watchdog.Start();
        string final;
        try{
            var action=args.Length==0 ? "" : args[0];
            Require(args.Length<=1 && (action=="" || action=="--collect" || action=="--model" || action=="--session"),"ARGS");
            session=action=="--session";
            if(session){
                Require(Env("PAGE_NAME")=="ZCode" && ModelName.IsMatch(Env("MODEL")),"ARGS");
                try{Require(sessionLock.WaitOne(0),"BUSY");}catch(AbandonedMutexException){}
            }
            final=action=="--model" ? "model "+ReadModel() : "done "+Convert.ToBase64String(Encoding.UTF8.GetBytes(Run(action=="--collect")));
        }
        catch(Stop error){
            bool stop=session && sent && (cancelRequested || error.Message=="TIMEOUT");
            final="fail "+(stop && StopOurTurn()?"STOP_REQUESTED":error.Message);
        }
        catch(Exception){final="fail UNKNOWN";}
        try{Restore();}catch(Exception){}
        Emit(final,true);
    }
}
