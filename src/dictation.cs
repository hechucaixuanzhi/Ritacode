using System;
using System.Globalization;
using System.Speech.Recognition;
using System.Text;
using System.Threading;

// One short-lived local session. No audio files or network services.
class Dictation {
    static int Main(string[] args) {
        Console.OutputEncoding=new UTF8Encoding(false);
        try {
            using(var engine=new SpeechRecognitionEngine(CultureInfo.GetCultureInfo("zh-CN")))
            using(var finished=new ManualResetEvent(false)) {
                engine.LoadGrammar(new DictationGrammar());
                var text=new StringBuilder();
                bool failed=false;
                engine.SpeechRecognized+=(s,e)=>{
                    var part=e.Result.Text.Trim();
                    if(part.Length==0)return;
                    if(text.Length>0)text.Append("，");
                    text.Append(part);
                };
                engine.RecognizeCompleted+=(s,e)=>{failed=e.Error!=null;finished.Set();};
                if(args.Length==1 && args[0]=="--sample")
                    {var wave=new System.IO.MemoryStream(); Console.OpenStandardInput().CopyTo(wave);wave.Position=0;engine.SetInputToWaveStream(wave);}
                else engine.SetInputToDefaultAudioDevice();
                engine.RecognizeAsync(RecognizeMode.Multiple);
                Console.WriteLine("ready");
                if(args.Length==0) {
                    var reader=new Thread(()=>{
                        try {
                            if(Console.ReadLine()=="stop")engine.RecognizeAsyncStop();
                            else engine.RecognizeAsyncCancel();
                        } catch {finished.Set();}
                    });
                    reader.IsBackground=true;
                    reader.Start();
                }
                if(!finished.WaitOne(120000)||failed)return 2;
                Console.WriteLine(text.ToString());
                return 0;
            }
        } catch(ArgumentException){return 3;}
          catch(Exception ex){if(args.Length>0)Console.WriteLine(ex);return 1;}
    }
}
