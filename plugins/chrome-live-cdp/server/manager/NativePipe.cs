// Loaded by Windows PowerShell 5.1 (Add-Type). No TCP listener and no third party binaries.
// This helper owns only the OS transport. No tool name, client identity or Chrome data is
// interpreted here. An untrusted client cannot supply its numeric channel ID or its PID.
using System;
using System.Collections.Concurrent;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class CDPMNativePipe {
    [StructLayout(LayoutKind.Sequential)]
    struct Attributes {
        public int length;
        public IntPtr descriptor;
        public int inherit;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafePipeHandle CreateNamedPipeW(string name, uint mode, uint pipeMode,
        uint instances, uint output, uint input, uint timeout, ref Attributes security);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);

    static readonly SecurityIdentifier sid=WindowsIdentity.GetCurrent().User;
    static readonly UTF8Encoding utf8=new UTF8Encoding(false,true);
    static readonly ConcurrentDictionary<int,Peer> peers=new ConcurrentDictionary<int,Peer>();
    static readonly object outputLock=new object();
    static readonly Stream output=Console.OpenStandardOutput();
    static string pipeName;
    static int next;
    static void Emit(string s) {
        byte[] data=utf8.GetBytes(s+"\n");
        lock(outputLock) {
            try { output.Write(data,0,data.Length); output.Flush(); }
            catch { Environment.Exit(7); }
        }
    }
    static void PrivateDirectory(string root) {
        DirectorySecurity acl=new DirectorySecurity();
        acl.SetAccessRuleProtection(true,false);
        acl.SetOwner(sid);
        acl.AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,
            InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
        var dir=Directory.CreateDirectory(root,acl);
        if ((dir.Attributes&FileAttributes.ReparsePoint)!=0) throw new IOException();
        var current=dir.GetAccessControl();
        var rules=current.GetAccessRules(true,true,typeof(SecurityIdentifier));
        if (!current.AreAccessRulesProtected || !sid.Equals(current.GetOwner(typeof(SecurityIdentifier))) ||
            rules.Count!=1 || !sid.Equals(rules[0].IdentityReference) ||
            ((FileSystemAccessRule)rules[0]).AccessControlType!=AccessControlType.Allow)
            throw new UnauthorizedAccessException();
    }
    static NamedPipeServerStream NewPipe(bool first) {
        PipeSecurity acl=new PipeSecurity();
        acl.SetAccessRuleProtection(true,false);
        acl.SetOwner(sid);
        acl.AddAccessRule(new PipeAccessRule(sid,PipeAccessRights.FullControl,AccessControlType.Allow));
        byte[] binary=acl.GetSecurityDescriptorBinaryForm();
        var mem=GCHandle.Alloc(binary,GCHandleType.Pinned);
        try {
            var attrs=new Attributes {length=Marshal.SizeOf(typeof(Attributes)),descriptor=mem.AddrOfPinnedObject()};
            // Always overlapped: a blocking read must not prevent a reply on the same handle.
            const uint DUPLEX=3, FIRST_PIPE_INSTANCE=0x80000, REJECT_REMOTE=8, OVERLAPPED=0x40000000;
            var h=CreateNamedPipeW(@"\\.\pipe\"+pipeName,DUPLEX|OVERLAPPED|(first?FIRST_PIPE_INSTANCE:0),
                REJECT_REMOTE,255,65536,65536,0,ref attrs);
            if(h.IsInvalid)throw new IOException("PIPE_UNAVAILABLE");
            var pipe=new NamedPipeServerStream(PipeDirection.InOut,true,false,h);
            var actual=pipe.GetAccessControl();
            var rules=actual.GetAccessRules(true,true,typeof(SecurityIdentifier));
            if (rules.Count!=1 || !sid.Equals(rules[0].IdentityReference) ||
                ((PipeAccessRule)rules[0]).AccessControlType!=AccessControlType.Allow) {
                pipe.Dispose();
                throw new UnauthorizedAccessException();
            }
            return pipe;
        } finally { mem.Free(); }
    }
    static void Start(ThreadStart fn) { new Thread(fn,262144){IsBackground=true}.Start(); }
    sealed class Peer {
        readonly NamedPipeServerStream pipe;
        readonly int id;
        readonly BlockingCollection<string> outgoing=new BlockingCollection<string>(4);
        public Peer(NamedPipeServerStream p,int i) { pipe=p;id=i; }
        public void Send(string s) {
            try { if(!outgoing.TryAdd(s))pipe.Dispose(); } catch(InvalidOperationException) {}
        }
        void Write() {
            try {
                foreach(string s in outgoing.GetConsumingEnumerable()){
                    byte[] bytes=utf8.GetBytes(s+"\n");
                    pipe.Write(bytes,0,bytes.Length);
                    pipe.Flush();
                }
            } catch { pipe.Dispose(); }
        }
        public void Run() {
            try {
                uint pid;
                if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid)||pid==0)return;
                Emit("+"+id+" "+pid);
                Start(Write);
                var buf=new byte[16384];
                using(var line=new MemoryStream()){
                    while(true) {
                        int n=pipe.Read(buf,0,buf.Length);
                        if(n==0)return;
                        int start=0;
                        for(int i=0;i<n;i++){
                            if(buf[i]!=10)continue;
                            line.Write(buf,start,i-start);
                            if(line.Length>420000)return;
                            string s=utf8.GetString(line.GetBuffer(),0,(int)line.Length);
                            if(s.IndexOf('\r')>=0)return;
                            Emit(id+" "+s);
                            line.SetLength(0); start=i+1;
                        }
                        line.Write(buf,start,n-start);
                        if(line.Length>420000)return;
                    }
                }
            } catch { /* client disconnect */ }
            finally {
                Peer ignored;
                peers.TryRemove(id,out ignored);
                outgoing.CompleteAdding();
                pipe.Dispose();
                Emit("-"+id);
            }
        }
    }
    static void Listen(NamedPipeServerStream listener) {
        try {
            while(true) {
                listener.WaitForConnection();
                var accepted=listener;
                // Keep at least one instance open from startup through shutdown.
                listener=NewPipe(false);
                if(peers.Count>=48){accepted.Dispose();continue;}
                var id=Interlocked.Increment(ref next);
                var peer=new Peer(accepted,id);
                if(!peers.TryAdd(id,peer))throw new IOException();
                Start(peer.Run);
            }
        } catch { Environment.Exit(8); }
    }
    public static void Run(string root,string testSuffix) {
        // Production always binds the same pipe for this account, even across copies.
        if(!String.IsNullOrEmpty(testSuffix) &&
           !System.Text.RegularExpressions.Regex.IsMatch(testSuffix,@"\A[a-f0-9]{32}\z"))
            throw new ArgumentException();
        if(String.IsNullOrEmpty(testSuffix)){
            var expected=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "ChromeLiveCDP-Manager");
            if(!String.Equals(Path.GetFullPath(root),Path.GetFullPath(expected),StringComparison.OrdinalIgnoreCase))
                throw new UnauthorizedAccessException();
        }
        pipeName="ChromeLiveCDP.Manager.v1."+sid.Value+(String.IsNullOrEmpty(testSuffix)?"":".test."+testSuffix);
        var listener=NewPipe(true);
        PrivateDirectory(root);
        Emit("READY "+pipeName);
        Start(delegate{Listen(listener);});
        using(var input=new StreamReader(Console.OpenStandardInput(),utf8,false,16384)){
            string s;
            while((s=input.ReadLine())!=null){
                int space=s.IndexOf(' ');
                int i; Peer p;
                if(space>0&&Int32.TryParse(s.Substring(0,space),out i)&&peers.TryGetValue(i,out p))
                    p.Send(s.Substring(space+1));
            }
        }
        // Parent stopped or crashed. Background threads must not outlive it.
        Environment.Exit(0);
    }
}
