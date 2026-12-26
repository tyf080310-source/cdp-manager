// Observe foreground changes without reading captions, typing, moving windows
// or bringing any application forward. Only aggregate counts leave this process.
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

const source=String.raw`
using System;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Threading;
public class WindowSample {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    static bool IsChrome(IntPtr hwnd) {
        uint pid;
        if(GetWindowThreadProcessId(hwnd,out pid)==0)return false;
        try {using(var p=Process.GetProcessById((int)pid)){return p.ProcessName=="chrome";}}
        catch {return false;}
    }
    static volatile bool done;
    public static void Sample(){
        int samples=0,switches=0,chromes=0,unknown=0;
        var timeline=new System.Collections.Generic.List<string>();
        IntPtr last=GetForegroundWindow();
        bool initial=IsChrome(last);
        Thread read=new Thread(delegate(){Console.ReadLine();done=true;});
        read.IsBackground=true;read.Start();
        Console.WriteLine("START");
        while(!done) {
            var handle=GetForegroundWindow();
            samples++;
            if(handle==IntPtr.Zero)unknown++;
            else if(handle!=last){
                switches++;
                bool isChrome=IsChrome(handle);
                if(isChrome)chromes++;
                if(timeline.Count<64)timeline.Add(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString()+":"+(isChrome?"C":"O"));
                last=handle;
            }
            Thread.Sleep(12);
        }
        Console.WriteLine("{0} {1} {2} {3} {4}",samples,switches,chromes,unknown,initial?1:0);
        Console.WriteLine(String.Join(",",timeline));
    }
}
`;
export async function foreground(){
  const command="$ErrorActionPreference='Stop'; Add-Type -TypeDefinition @'\n"+source+"\n'@; [WindowSample]::Sample()";
  const child=spawn(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stderr.resume();
  const it=createInterface({input:child.stdout,terminal:false})[Symbol.asyncIterator]();
  const timer=setTimeout(()=>child.kill(),20000);
  try{if((await it.next()).value!=='START')throw new Error('FOREGROUND_SAMPLER_FAILED')}
  finally{clearTimeout(timer)}
  return async()=>{
    child.stdin.end('\n');
    const {value}=await it.next();
    if(!/^\d+ \d+ \d+ \d+ [01]$/.test(value??''))throw new Error('FOREGROUND_DATA_MISSING');
    const [samples,changes,toChrome,unknown,initialChrome]=value.split(' ').map(Number);
    const events=(await it.next()).value.split(',').filter(Boolean).map(x=>{
      const [at,what]=x.split(':');return {at:Number(at),chrome:what==='C'};
    });
    return {samples,changes,toChrome,unknown,initialChrome:!!initialChrome,periodMs:12,events};
  };
}
