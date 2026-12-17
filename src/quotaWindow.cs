// Windows accessibility adapter for two specific desktop subscription panels.
// No credentials, global input, window activation or browser debugging.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

internal static class QuotaWindow {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out int id);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr handle);
    [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr handle);
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x,y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr handle,ref Point pt);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr handle,out Rect bounds);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr handle,uint message,IntPtr key,IntPtr point,uint flags,uint ms,out IntPtr result);
    static readonly Stopwatch elapsed=Stopwatch.StartNew();
    static AutomationElement root;
    static IntPtr window;
    static int pid;
    static bool zcode;
    static bool userTookOver;
    static IntPtr initialFocus;
    static string Env(string name){ return Environment.GetEnvironmentVariable("RITA_"+name) ?? ""; }
    static bool Matches(string path){
        foreach(string k in new[]{"EXPECTED_PATH","PHYSICAL_PATH","CHILD_PATH","CHILD_PHYSICAL_PATH"})
            if(!String.IsNullOrEmpty(path)&&String.Equals(path,Env(k),StringComparison.OrdinalIgnoreCase))return true;
        return false;
    }
    delegate bool Enumerate(IntPtr h,IntPtr ignored);
    [DllImport("user32.dll")] static extern bool EnumWindows(Enumerate callback,IntPtr ignored);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int size);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
    static bool hidden, minimized, ambiguous, attempted;
    static IntPtr TrayWindow(int process){
        IntPtr found=IntPtr.Zero;
        EnumWindows(delegate(IntPtr h,IntPtr ignored){
            int owner;
            GetWindowThreadProcessId(h,out owner);
            if(owner!=process || IsWindowVisible(h) || GetWindowTextLength(h)==0)return true;
            var cls=new StringBuilder(128);
            GetClassName(h,cls,128);
            if(cls.ToString()!="Chrome_WidgetWin_1")return true;
            if(found!=IntPtr.Zero){ambiguous=true;return false;}
            found=h;
            return true;
        },IntPtr.Zero);
        return found;
    }
    // Newer releases host Buddy in a separate settings window. Never open it or
    // navigate away from another settings page while searching for this tab.
    static IntPtr WorkPanel(int process){
        IntPtr found=IntPtr.Zero;
        int fg;
        GetWindowThreadProcessId(GetForegroundWindow(),out fg);
        if(fg==process)return found;
        EnumWindows(delegate(IntPtr h,IntPtr ignored){
            int owner;
            GetWindowThreadProcessId(h,out owner);
            if(owner!=process||GetWindowTextLength(h)==0)return true;
            if(GetForegroundWindow()!=initialFocus){ambiguous=true;return false;}
            var cls=new StringBuilder(128);GetClassName(h,cls,128);
            if(cls.ToString()!="Chrome_WidgetWin_1")return true;
            try{
                var doc=AutomationElement.FromHandle(h);
                if(doc==null||doc.Current.ProcessId!=process)return true;
                if(One(doc,ControlType.Button,"Buddy加油站")==null&&One(doc,ControlType.Text,"Buddy加油站")==null)return true;
                if(found!=IntPtr.Zero){ambiguous=true;return false;}
                found=h;
            }catch(ElementNotAvailableException){}
            return true;
        },IntPtr.Zero);
        return found;
    }
    static bool Bind(){
        string name=Env("PAGE_NAME");
        zcode=name=="ZCode";
        if(!zcode && name!="DoubaoWork" && !(Rewards()&&(name=="WorkBuddy-app"||name=="MiniMax Code"||name=="Kimi Code")))return false;
        foreach(Process p in Process.GetProcessesByName(name))using(p){
            try{
                IntPtr h=p.MainWindowHandle;
                if(!Matches(p.MainModule.FileName))continue;
                if(Rewards()&&name=="WorkBuddy-app"){var settings=WorkPanel(p.Id);if(settings!=IntPtr.Zero)h=settings;}
                if(h==IntPtr.Zero)h=TrayWindow(p.Id);
                if(h==IntPtr.Zero)continue;
                if(window!=IntPtr.Zero){ambiguous=true;return false;}
                window=h;pid=p.Id;
            }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
        }
        if(window==IntPtr.Zero || ambiguous)return false;
        hidden=!IsWindowVisible(window);minimized=IsIconic(window);
        if(!Background()){ambiguous=true;return false;}
        root=AutomationElement.FromHandle(window);
        return root!=null && root.Current.ProcessId==pid;
    }
    static bool Background(){
        int fg,owner;
        IntPtr focus=GetForegroundWindow();
        GetWindowThreadProcessId(focus,out fg);
        GetWindowThreadProcessId(window,out owner);
        if(fg==pid || focus!=initialFocus || fg==0)userTookOver=true;
        var popup=GetLastActivePopup(window);
        return focus!=IntPtr.Zero && !userTookOver && pid==owner && hidden==!IsWindowVisible(window) && minimized==IsIconic(window)
          && (popup==window || !IsWindowVisible(popup)) && elapsed.ElapsedMilliseconds<14100;
    }
    static Condition Named(string text){
        return new PropertyCondition(AutomationElement.NameProperty,text);
    }
    static Condition Kind(ControlType type){
        return new PropertyCondition(AutomationElement.ControlTypeProperty,type);
    }
    static AutomationElement Find(string text, ControlType type){
        return root.FindFirst(TreeScope.Descendants,new AndCondition(Kind(type),Named(text)));
    }
    static bool Heading(string text){return Find(text,ControlType.Text)!=null;}
    static AutomationElement Button(string label){return Find(label,ControlType.Button);}
    static AutomationElement Avatar(){
        var buttons=root.FindAll(TreeScope.Descendants,Kind(ControlType.Button));
        AutomationElement found=null;
        foreach(AutomationElement el in buttons){
            var c=el.Current;
            if(c.IsPassword)continue;
            if(c.HelpText!="Ctrl+Shift+," && !(c.AutomationId.StartsWith("radix-") && Regex.IsMatch(c.Name,@"^.{1,50}\s免费体验$")))continue;
            if(found!=null)return null;
            found=el;
        }
        return found;
    }
    // Doubao's Radix trigger listens for a down event. Accessibility Expand
    // brings the app to the foreground. Address the matched window only and
    // require a stable, uniquely identified control wholly in the client.
    static bool LocalButton(Func<AutomationElement> locate,bool claim=false){
        if(!Rewards()||!Background())return false;
        var el=locate();
        if(el==null)return false;
        var c=el.Current;
        if(c.ProcessId!=pid || !c.IsEnabled || c.IsPassword || (c.IsOffscreen&&!IsIconic(window)))return false;
        var r=c.BoundingRectangle;
        if(r.IsEmpty || r.Width<12 || r.Height<8 || r.Width>600 || r.Height>140)return false;
        var pt=new Point{x=(int)(r.Left+r.Width/2),y=(int)(r.Top+r.Height/2)};
        Rect bounds;
        if(!ScreenToClient(window,ref pt)||!GetClientRect(window,out bounds)||
           pt.x<0||pt.y<0||pt.x>=bounds.right||pt.y>=bounds.bottom)return false;
        var verify=locate();
        if(verify==null || !Automation.Compare(el,verify) || verify.Current.BoundingRectangle!=r || !Background())return false;
        // Never invoke an accessibility action that can activate a background app.
        IntPtr packed=new IntPtr((pt.y<<16)|(pt.x&65535)),result;
        if(SendMessageTimeout(window,0x201,new IntPtr(1),packed,2,500,out result)==IntPtr.Zero)return false;
        if(!Background())return false;
        if(claim)attempted=true;
        return SendMessageTimeout(window,0x202,IntPtr.Zero,packed,2,500,out result)!=IntPtr.Zero;
    }
    static bool OnPlan(){
        if(zcode) return Heading("模型设置") && Button("返回工作区")!=null &&
          ((Heading("剩余额度") && (Heading("GLM Coding Plan 体验卡") || Heading("编程套餐"))) || Heading("今日余额"));
        return Find("订阅",ControlType.Document)!=null && Heading("订阅与额度管理") && Button("可用额度")!=null;
    }
    static bool Wait(Func<bool> check, int ms){
        long end=Math.Min(elapsed.ElapsedMilliseconds+ms,11500);
        do{
            Thread.Sleep(170);
            if(!Background())return false;
            if(check())return true;
        }while(elapsed.ElapsedMilliseconds<end);
        return false;
    }
    static readonly Regex quota=new Regex(@"^(?:GLM Coding Plan 体验卡|到期\s*\d{1,2}月\d{1,2}日|剩余额度|5\s*小时剩余|每周剩余|ZCode MCP|ZCode 预置插件 MCP 每日合计额度|[\d.]+\s*%|[\d,]+(?:\s*/\s*[\d,]+)?(?:\s*tokens?)?|\d{1,2}月\d{1,2}日|编程套餐|个人|团队|今日余额|GLM-[\d.]+(?:-(?:Flash|Turbo|Plus|Air))?|订阅与额度管理|获赠套餐生效中\s*·\s*20\d\d年\d{1,2}月\d{1,2}日到期|可用额度|套餐|赠送|小豆体验套餐\s*已用\s*[\d,]+\s*/\s*[\d,]+)$",RegexOptions.IgnoreCase);
    static List<string> Labels(){
        var list=new List<string>();
        var result=root.FindAll(TreeScope.Descendants,new OrCondition(Kind(ControlType.Text),Kind(ControlType.Button),Kind(ControlType.ProgressBar)));
        if(result.Count>1500)return list;
        bool inside=false;
        foreach(AutomationElement item in result){
            var c=item.Current;
            if(c.IsPassword || c.ProcessId!=pid)continue;
            string t=c.Name.Trim();
            if(t.Length>96 || t.IndexOfAny(new[]{'\n','\r'})>=0)continue;
            if(!inside)inside=zcode ? (t=="GLM Coding Plan 体验卡" || t=="编程套餐" || t=="今日余额") : t=="订阅与额度管理";
            if(!inside)continue;
            if(t=="加油包" || t=="模型列表" || t=="查看全部" || t=="订阅豆包")break;
            if(quota.IsMatch(t))list.Add(t);
            if(list.Count>160)return new List<string>();
        }
        return list;
    }
    static List<string> CopyPanel(){
        // First render may be cached. Accept only a stable, complete set of labels.
        var first=Labels();
        Thread.Sleep(350);
        if(!Background()||!OnPlan())return null;
        var next=Labels();
        if(String.Join("\n",first)!=String.Join("\n",next)){
            Thread.Sleep(450);
            if(!OnPlan() || String.Join("\n",next)!=String.Join("\n",Labels()))return null;
        }
        if(next.Count==0)return null;
        if(zcode && next.Contains("GLM Coding Plan 体验卡") && (!next.Contains("每周剩余") || !next.Contains("ZCode MCP")))return null;
        return next;
    }
    static string Run(out List<string> rows){
        rows=null;
        initialFocus=GetForegroundWindow();
        if(initialFocus==IntPtr.Zero)return "busy";
        if(!Bind())return ambiguous?"busy":"offline";
        if(!Background())return "busy";
        if(!Rewards()){
            // Never navigate to billing, even on an explicit refresh.
            if(!OnPlan())return "notopen";
            var sample=CopyPanel();
            if(!Background())return "busy";
            rows=sample;
            return rows==null?"partial":"static";
        }
        string result=QueryRewards();
        if(attempted&&!result.StartsWith("claimed")&&!result.StartsWith("pending")&&!result.Contains("+"))return "pending";
        if(!Background()&&!attempted)return "busy";
        return result;
    }
    static bool VerifyOnly(){return Env("VERIFY_ONLY")=="yes";}
    static bool Rewards(){return Env("REWARD")=="daily";}
    static AutomationElement One(AutomationElement area, ControlType kind,string label){
        if(area==null)return null;
        var matches=area.FindAll(TreeScope.Descendants,new AndCondition(Kind(kind),Named(label)));
        return matches.Count==1?matches[0]:null;
    }
    static bool Invoke(AutomationElement item){
        if(item==null || !Background() || !item.Current.IsEnabled || item.Current.IsPassword)return false;
        return LocalButton(()=>item);
    }
    static bool Claim(AutomationElement item){
        if(VerifyOnly()||item==null||!Background()||!item.Current.IsEnabled)return false;
        return LocalButton(()=>item,true);
    }
    static AutomationElement RewardDoc(){
        var doc=One(root,ControlType.Document,zcode?"奖励中心 | ZCode":"免费用豆包工作");
        if(doc==null)return null;
        object pattern;
        if(!doc.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))return null;
        Uri url;
        if(!Uri.TryCreate(((ValuePattern)pattern).Current.Value,UriKind.Absolute,out url))return null;
        return url.GetLeftPart(UriPartial.Path)==(zcode?"https://zcode.z.ai/cn/rewards":"https://www.doubao.com/pc/agent-explore")?doc:null;
    }
    static bool Has(string name){return Heading(name)||Button(name)!=null;}
    static bool Already(){return Has("今日已领取")||Has("今日已领")||Has("今日已签到")||Has("今日已签");}
    static string WorkReward(){
        if(Heading("Buddy加油站")&&Heading("每日可领")&&Already())return "already";
        if(!Heading("每日可领")){
            var tab=One(root,ControlType.Button,"Buddy加油站");
            if(tab==null)return "missing";
            if(!Invoke(tab)||!Wait(()=>Heading("每日可领")||Heading("Buddy加油站")||Has("立即前往"),3000))return "unknown";
        }
        if(!Heading("Buddy加油站") && Button("Buddy加油站")==null)return "missing";
        if(Heading("每日可领")&&Already())return "already";
        if(Has("立即前往") && Button("立即领取")==null)return "external";
        if(!Wait(()=>Already()||Button("立即领取")!=null||Heading("活动已结束"),3200))return "missing";
        if(Heading("每日可领")&&Already())return "already";
        if(Heading("活动已结束"))return "ended";
        var b=One(root,ControlType.Button,"立即领取");
        if(b==null||b.Current.AutomationId!="go"||!Heading("每日可领")||!Heading("积分，有效期为领取之日起1个月"))return "unknown";
        if(VerifyOnly())return "pending";
        if(!Claim(b))return "unknown";
        return Wait(()=>Heading("领取成功")||Already(),4700)?"claimed":"pending";
    }
    static string KimiReward(){
        // Never follow promotional links or infer check-in from subscription quota.
        var panel=One(root,ControlType.Window,"每日签到")??One(root,ControlType.Window,"福利中心")
            ??One(root,ControlType.Group,"每日签到");
        if(panel==null)return "missing";
        Func<bool> signed=()=>One(panel,ControlType.Text,"今日已签到")!=null||One(panel,ControlType.Button,"今日已签到")!=null
            ||One(panel,ControlType.Text,"今日已领")!=null;
        if(signed())return "already";
        if(One(panel,ControlType.Text,"活动已结束")!=null)return "ended";
        if(One(panel,ControlType.Text,"活动暂未开始")!=null)return "inactive";
        var button=One(panel,ControlType.Button,"免费签到")??One(panel,ControlType.Button,"签到领积分");
        if(button==null||(panel.Current.Name!="每日签到"&&One(panel,ControlType.Text,"每日签到")==null))return "missing";
        if(VerifyOnly())return "pending";
        if(!Claim(button))return "unknown";
        return Wait(()=>One(panel,ControlType.Text,"签到成功")!=null||signed(),4000)?"claimed":"pending";
    }
    static string MiniReward(){
        if(Button("关于签到积分")!=null&&Has("今日已签到"))return "already";
        if(Button("关于签到积分")==null){
            var menu=Find("每日签到",ControlType.MenuItem);
            if(menu==null){
                AutomationElement label=null;
                foreach(AutomationElement b in root.FindAll(TreeScope.Descendants,Kind(ControlType.Button))){
                    if(!b.Current.Name.StartsWith("用量: 积分"))continue;
                    var x=TreeWalker.ControlViewWalker.GetPreviousSibling(b);
                    if(x!=null&&x.Current.ControlType==ControlType.Text)label=x;
                }
                if(label==null)return "missing";
                if(!LocalButton(()=>label)||!Wait(()=>Find("每日签到",ControlType.MenuItem)!=null,2100))return "sleeping";
            }
            if(!LocalButton(()=>One(root,ControlType.MenuItem,"每日签到"))||!Wait(()=>Button("关于签到积分")!=null||Has("今日已签到"),3000))return hidden||minimized?"sleeping":"unknown";
        }
        if(Has("今日已签到"))return "already";
        if(VerifyOnly())return "pending";
        if(!Heading("每日签到")||Find("签到进度",ControlType.List)==null)return "unknown";
        foreach(var n in new[]{"立即签到","今日签到","签到","签到领积分"}){
            if(Claim(One(root,ControlType.Button,n)))return Wait(()=>Has("今日已签到")||Heading("签到成功"),5000)?"claimed":"pending";
        }
        return "none";
    }
    static AutomationElement ZProfile(){
        if(Button("设置")==null || Button("返回工作区")!=null)return null;
        var mobile=Button("移动端远程控制");
        if(mobile!=null){
            var prev=TreeWalker.ControlViewWalker.GetPreviousSibling(mobile);
            if(prev!=null && prev.Current.ControlType==ControlType.Button && prev.Current.AutomationId.StartsWith("radix-"))return prev;
        }
        AutomationElement found=null;
        foreach(AutomationElement b in root.FindAll(TreeScope.Descendants,Kind(ControlType.Button))){
            if(!b.Current.AutomationId.StartsWith("radix-")||b.Current.Name==""||b.FindFirst(TreeScope.Descendants,Named(b.Current.Name))==null)continue;
            if(found!=null)return null;
            found=b;
        }
        return found;
    }
    static string PageReward(){
        if(!zcode && SignedToday())return "already";
        if(OnPlan())return "sleeping";
        return OpenReward();
    }
    static string OpenReward(){
        var doc=RewardDoc();
        bool opened=doc==null;
        string link=zcode?"邀请好友 奖励":"免费用豆包工作";
        if(opened){
            if(Find(link,ControlType.MenuItem)==null){
                if(root.FindFirst(TreeScope.Descendants,Kind(ControlType.Window))!=null||Heading("正在工作中"))return "busy";
                if((zcode?ZProfile():Avatar())==null)return "missing";
                if(!LocalButton(()=>zcode?ZProfile():Avatar()))return "blocked";
                if(!Wait(()=>Find(link,ControlType.MenuItem)!=null,2500))return hidden||minimized?"sleeping":"unknown";
            }
            Thread.Sleep(300);
            if(!LocalButton(()=>One(root,ControlType.MenuItem,link)))return "option";
            if(!Wait(()=>RewardDoc()!=null,5200))return hidden||minimized?"sleeping":"page";
        }
        try{
            doc=RewardDoc();
            if(!Wait(()=>One(doc,ControlType.Text,"活动已结束")!=null||One(doc,ControlType.Text,"每日签到")!=null||One(doc,ControlType.Text,"今日已签到")!=null||One(doc,ControlType.Text,"活动暂时还没开始")!=null||One(doc,ControlType.Button,"今日已签到")!=null||One(doc,ControlType.Button,"立即签到")!=null,3300))return "none";
            if(One(doc,ControlType.Text,"活动已结束")!=null)return "ended";
            if(zcode&&One(doc,ControlType.Text,"活动暂时还没开始")!=null)return "inactive";
            bool daily=One(doc,ControlType.Button,"今日已签到")!=null || One(doc,ControlType.Text,"今日已签到")!=null;
            bool claimed=false;
            if(!VerifyOnly()&&!daily&&One(doc,ControlType.Text,"每日签到")!=null){
                foreach(var name in new[]{"立即签到","签到","今日签到","签到领额度"}){
                    var b=One(doc,ControlType.Button,name);
                    if(b==null||!b.Current.IsEnabled)continue;
                    if(!Claim(b))return "unknown";
                    claimed=Wait(()=>One(doc,ControlType.Text,"签到成功")!=null||One(doc,ControlType.Button,"今日已签到")!=null||One(doc,ControlType.Text,"今日已签到")!=null,3000);
                    if(!claimed)return "pending";
                    break;
                }
            }
            if(zcode)return claimed?"claimed":daily?"already":"none";
            var section=doc.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.AutomationIdProperty,"explore-tasks"));
            if(section==null||!Heading("做任务 领额度"))return claimed?"claimed":daily?"already":"unconfirmed";
            int extra=0;
            if(!VerifyOnly())foreach(int val in new[]{200,500,1300}){
                var b=One(section,ControlType.Button,"额外领 "+val+" 点额度");
                if(b==null||!b.Current.IsEnabled)continue;
                int before=Points(section);
                if(before<0||!Claim(b))break;
                if(!Wait(()=>Points(section)>=before+val,2600))return "pending"+(extra>0?"+"+extra:"");
                extra+=val;
            }
            if(!claimed&&!daily&&opened){
                var total=PointButton(section);
                if(total!=null && (Invoke(total)||LocalButton(()=>PointButton(section)))){
                    Wait(()=>{daily=SignedToday();return daily;},3200);
                }
            }
            return (claimed?"claimed":daily?"already":"unconfirmed")+(extra>0?"+"+extra:"");
        }finally{
            if(opened&&Background()&&RewardDoc()!=null){
                if(!zcode)Invoke(One(root,ControlType.Button,"关闭标签页：免费用豆包工作"));
                else if(Heading("奖励中心"))LocalButton(()=>One(root,ControlType.Button,"关闭"));
            }
        }
    }
    static AutomationElement PointButton(AutomationElement section){
        foreach(AutomationElement b in section.FindAll(TreeScope.Descendants,Kind(ControlType.Button)))
            if(Regex.IsMatch(b.Current.Name,@"^[\d,]+ 点$"))return b;
        return null;
    }
    static int Points(AutomationElement section){
        var b=PointButton(section);int n;
        return b!=null&&Int32.TryParse(b.Current.Name.Replace(",","").Split(' ')[0],out n)?n:-1;
    }
    static bool SignedToday(){
        var d=Find("奖励发放明细",ControlType.Window);
        if(d==null)return false;
        int near=0;
        var day=DateTime.Today;
        foreach(AutomationElement item in d.FindAll(TreeScope.Descendants,Condition.TrueCondition)){
            string name=item.Current.Name;
            var stamp=Regex.Match(name,@"^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:\s|$)");
            if(stamp.Success)near=int.Parse(stamp.Groups[1].Value)==day.Year&&int.Parse(stamp.Groups[2].Value)==day.Month&&int.Parse(stamp.Groups[3].Value)==day.Day?3:0;
            else if(name=="每日签到"&&near>0)return true;
            else if(name!="")near--;
        }
        return false;
    }
    static string QueryRewards(){
            if(root.FindFirst(TreeScope.Children,Condition.TrueCondition)==null)return "sleeping";
            if(Env("PAGE_NAME")=="Kimi Code")return KimiReward();
            if(Env("PAGE_NAME")=="WorkBuddy-app")return WorkReward();
            if(Env("PAGE_NAME")=="MiniMax Code")return MiniReward();
            return PageReward();
    }
    [MTAThread]
    public static void Main(){
        Console.OutputEncoding=new UTF8Encoding(false);
        SetProcessDPIAware();
        Mutex gate=null;
        bool acquired=false;
        try{
            // A foreground instance and a background probe can be different
            // processes. Never navigate to billing during a ZCode turn.
            if(Env("PAGE_NAME")=="ZCode"){
                gate=new Mutex(false,@"Local\Ritacode-ZCode-Session");
                try{acquired=gate.WaitOne(0);}catch(AbandonedMutexException){acquired=true;}
                if(!acquired){Console.WriteLine("busy");return;}
            }
            List<string> rows;
            string status=Run(out rows);
            Console.WriteLine(status);
            if(rows!=null)foreach(var text in rows)Console.WriteLine(text);
        }catch(Exception){Console.WriteLine(attempted?"pending":"unknown");}
        finally{
            if(acquired)gate.ReleaseMutex();
            if(gate!=null)gate.Dispose();
        }
    }
}


