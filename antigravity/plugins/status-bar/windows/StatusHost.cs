using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

internal static class StatusHost {
    static readonly string Self = Assembly.GetExecutingAssembly().Location;
    static readonly string Dir = Path.GetDirectoryName(Self);
    static readonly string Script = Path.Combine(Dir, "statusline.mjs");
    static readonly Encoding Utf8 = new UTF8Encoding(false);
    static readonly Regex Colors = new Regex("\x1b\\[[0-9;]*m");
    static string NodeExe() {
        string env = Environment.GetEnvironmentVariable("AGY_STATUS_BAR_NODE");
        if (!string.IsNullOrEmpty(env)) return env;
        string pathFile = Path.Combine(Dir, "node-path.txt");
        try {
            if (File.Exists(pathFile)) {
                string p = File.ReadAllText(pathFile, Utf8).Trim();
                if (!string.IsNullOrEmpty(p) && File.Exists(p)) return p;
            }
        } catch (Exception) {}
        return "node.exe";
    }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct ProcessEntry {
        internal uint size, usage, pid;
        internal IntPtr heap;
        internal uint module, threads, parent;
        internal int priority;
        internal uint flags;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] internal string exe;
    }
    [StructLayout(LayoutKind.Sequential)] struct Coord {internal short X,Y;}
    [StructLayout(LayoutKind.Sequential)] struct Rect {internal short Left,Top,Right,Bottom;}
    [StructLayout(LayoutKind.Sequential)] struct ScreenInfo {
        internal Coord Size,Cursor;
        internal ushort Attributes;
        internal Rect Window;
        internal Coord Maximum;
    }
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct CharInfo {internal char Char;internal ushort Attributes;}
    [StructLayout(LayoutKind.Sequential)]
    struct ScreenInfoEx {
        internal uint Size;internal Coord Buffer,Cursor;internal ushort Attributes;
        internal Rect Window;internal Coord Maximum;internal ushort Popup;internal int Fullscreen;
        [MarshalAs(UnmanagedType.ByValArray,SizeConst=16)] internal uint[] Colors;
    }
    [DllImport("kernel32.dll")] static extern SafeFileHandle CreateToolhelp32Snapshot(uint flags,uint pid);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32FirstW(SafeFileHandle h,ref ProcessEntry e);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32NextW(SafeFileHandle h,ref ProcessEntry e);
    [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll")] static extern bool FreeConsole();
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern SafeFileHandle CreateFileW(string file,uint access,uint share,IntPtr sa,uint disposition,uint flags,IntPtr template);
    [DllImport("kernel32.dll")] static extern bool GetConsoleScreenBufferInfo(SafeFileHandle h,out ScreenInfo s);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool ReadConsoleOutputCharacterW(SafeFileHandle h,StringBuilder text,uint len,Coord p,out uint count);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool WriteConsoleW(SafeFileHandle h,string s,uint len,out uint count,IntPtr unused);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool WriteConsoleOutputCharacterW(SafeFileHandle h,string s,uint len,Coord at,out uint count);
    [DllImport("kernel32.dll")] static extern bool ReadConsoleOutputAttribute(SafeFileHandle h,[Out] ushort[] attrs,uint len,Coord at,out uint count);
    [DllImport("kernel32.dll")] static extern bool WriteConsoleOutputAttribute(SafeFileHandle h,ushort[] attrs,uint len,Coord at,out uint count);
    [DllImport("kernel32.dll")] static extern bool GetConsoleScreenBufferInfoEx(SafeFileHandle h,ref ScreenInfoEx s);
    [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string command,out int argc);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);

    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo {
        internal uint Size;
        internal IntPtr Reserved, Desktop, Title;
        internal uint X, Y, Width, Height, CharsX, CharsY, Fill, Flags;
        internal ushort ShowWindow, ReservedBytes;
        internal IntPtr ReservedData, Stdin, Stdout, Stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        internal IntPtr Process, Thread;
        internal uint Pid, Tid;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcessW(string application, StringBuilder command, IntPtr processSecurity,
        IntPtr threadSecurity, bool inheritHandles, uint flags, IntPtr environment, string cwd,
        ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder exe, ref uint size);

    static Process Owner() {
        var entries = new Dictionary<uint,ProcessEntry>();
        using (var snap=CreateToolhelp32Snapshot(2,0)) {
            var e=new ProcessEntry(); e.size=(uint)Marshal.SizeOf(e);
            if (snap.IsInvalid || !Process32FirstW(snap,ref e)) return null;
            do { entries[e.pid]=e; } while (Process32NextW(snap,ref e));
        }
        uint pid=(uint)Process.GetCurrentProcess().Id;
        for (int i=0;i<6;i++) {
            ProcessEntry e;
            if (!entries.TryGetValue(pid,out e)) break;
            if (string.Equals(e.exe,"agy.exe",StringComparison.OrdinalIgnoreCase)) return Process.GetProcessById((int)pid);
            // Only traverse through self and cmd.exe shells so nested tool runs
            // (e.g. powershell/node tests inside agy) never hijack the live session.
            if (i>0 && !string.Equals(e.exe,"cmd.exe",StringComparison.OrdinalIgnoreCase)) break;
            pid=e.parent;
        }
        return null;
    }
    static string Quote(string value) {
        return "\"" + Regex.Replace(Regex.Replace(value, "(\\\\*)\"", "$1$1\\\""), "(\\\\+)$", "$1$1") + "\"";
    }
    static string Key(Process owner) {return "agy-status-bar-"+owner.Id+"-"+owner.StartTime.ToUniversalTime().Ticks;}
    static string PipeName(string key) {return key+"-render";}
    // agy stops statusline callbacks after 5 seconds and records a failure, which
    // surfaces as a TUI error. Keep the entire callback (startup, stdin, warm pipe
    // or cold Node render, and cached fallback) well inside that wall-clock budget.
    const int InputDeadline=1000,RenderDeadline=3000,TotalDeadline=3700,ColdFirstDeadline=4300,StandaloneDeadline=15000;
    const int PipeConnectTimeoutMs=150,WarmPrewarmTimeoutMs=8000,LocalDebounceMs=1000;
    enum PipeStatus { Unavailable, Success, RenderFailed }
    static int RemainingMs(Stopwatch started,int deadlineMs) {
        int left=deadlineMs-(int)started.ElapsedMilliseconds;
        return left>0?left:0;
    }
    static void ObserveFault(Task task) {
        if(task!=null) task.ContinueWith(delegate(Task t) {var _=t.Exception;},TaskContinuationOptions.OnlyOnFaulted);
    }
    static bool ReadExact(Stream stream,byte[] buffer,int count) {
        int offset=0;
        while(offset<count) {
            int n=stream.Read(buffer,offset,count-offset);
            if(n<=0) return false;
            offset+=n;
        }
        return true;
    }
    static string ReadInput(Stopwatch started,int deadlineMs) {
        int waitMs=Math.Min(InputDeadline,RemainingMs(started,deadlineMs));
        if(waitMs<=0) return null;
        var buffer=new MemoryStream();var gate=new object();
        var reader=new Thread(delegate() {
            var chunk=new byte[8192];
            try {
                var stdin=Console.OpenStandardInput();int n;
                while((n=stdin.Read(chunk,0,chunk.Length))>0){lock(gate){buffer.Write(chunk,0,n);}}
            } catch(Exception) {}
        });
        reader.IsBackground=true;reader.Start();
        if(!reader.Join(waitMs)) return null;
        string input;lock(gate){input=Utf8.GetString(buffer.ToArray());}
        if(input.Length>0 && input[0]=='\uFEFF') input=input.Substring(1);
        return string.IsNullOrWhiteSpace(input) ? null : input;
    }
    static string EffectiveLine(string[] native,string[] overlay) {
        if (native==null || native.Length<2 || string.IsNullOrEmpty(native[1])) return null;
        if (native.Length>=6 && overlay!=null && overlay.Length>=2 && overlay[0]==native[2] && !string.IsNullOrEmpty(overlay[1]))
            return overlay[1];
        return native[1];
    }
    static string Cached(string file) {
        if(file==null) return null;
        string line=EffectiveLine(Lines(file),Lines(file+".renewed"));
        if(string.IsNullOrEmpty(line)) return null;
        return line.EndsWith("⠀") ? line : line+"⠀";
    }
    static bool WatcherRunning(string key) {
        try {using(EventWaitHandle.OpenExisting("Local\\"+key+"-update")) return true;}
        catch(WaitHandleCannotBeOpenedException) {return false;}
        catch(Exception) {return false;}
    }
    static PipeStatus TryPipeRender(string key,string input,Stopwatch started,int deadlineMs,out string result) {
        result=null;
        if(!WatcherRunning(key)) return PipeStatus.Unavailable;
        int connectBudget=Math.Min(PipeConnectTimeoutMs,RemainingMs(started,deadlineMs));
        if(connectBudget<=0) return PipeStatus.RenderFailed;
        NamedPipeClientStream client=null;
        try {
            client=new NamedPipeClientStream(".",PipeName(key),PipeDirection.InOut,PipeOptions.None);
            try {client.Connect(connectBudget);}
            catch(Exception) {return PipeStatus.Unavailable;}
            int remaining=RemainingMs(started,deadlineMs);
            if(remaining<50) return PipeStatus.RenderFailed;
            int serverTimeout=Math.Min(RenderDeadline,Math.Max(100,remaining-50));
            byte[] payloadBytes=Utf8.GetBytes(input);
            string rendered=null;
            var io=Task.Run<PipeStatus>(delegate() {
                byte[] req=new byte[8+payloadBytes.Length];
                Buffer.BlockCopy(BitConverter.GetBytes(serverTimeout),0,req,0,4);
                Buffer.BlockCopy(BitConverter.GetBytes(payloadBytes.Length),0,req,4,4);
                Buffer.BlockCopy(payloadBytes,0,req,8,payloadBytes.Length);
                client.Write(req,0,req.Length);
                client.Flush();
                int status=client.ReadByte();
                if(status!=1) return PipeStatus.RenderFailed;
                byte[] lenBuf=new byte[4];
                if(!ReadExact(client,lenBuf,4)) return PipeStatus.RenderFailed;
                int outLen=BitConverter.ToInt32(lenBuf,0);
                if(outLen<0 || outLen>4*1024*1024) return PipeStatus.RenderFailed;
                byte[] outBytes=new byte[outLen];
                if(outLen>0 && !ReadExact(client,outBytes,outLen)) return PipeStatus.RenderFailed;
                rendered=Utf8.GetString(outBytes);
                return PipeStatus.Success;
            });
            if(!io.Wait(remaining)) {
                ObserveFault(io);
                try {client.Dispose();} catch(Exception) {}
                return PipeStatus.RenderFailed;
            }
            if(io.Status!=TaskStatus.RanToCompletion) return PipeStatus.RenderFailed;
            if(io.Result==PipeStatus.Success) result=rendered;
            return io.Result;
        } catch(Exception) {return PipeStatus.RenderFailed;}
        finally {if(client!=null){try{client.Dispose();}catch(Exception){}}}
    }
    static bool Render(string input,string file,Stopwatch started,int deadlineMs,out string result) {
        result=null;Process child=null;
        try {
            if(RemainingMs(started,deadlineMs)<150) return false;
            var info=new ProcessStartInfo(NodeExe(), Quote(Script));
            info.UseShellExecute=false;info.CreateNoWindow=true;
            info.RedirectStandardInput=true;info.RedirectStandardOutput=true;info.RedirectStandardError=true;
            info.StandardOutputEncoding=Utf8;info.StandardErrorEncoding=Utf8;
            if (file!=null) info.EnvironmentVariables["AGY_STATUS_BAR_WINDOWS_FILE"]=file;
            else info.EnvironmentVariables.Remove("AGY_STATUS_BAR_WINDOWS_FILE");
            child=Process.Start(info);
            var output=Task.Run(()=>child.StandardOutput.ReadToEnd());
            var error=Task.Run(()=>child.StandardError.ReadToEnd());
            byte[] bytes=Utf8.GetBytes(input);
            Task.Run(delegate() {try{using(var pipe=child.StandardInput.BaseStream) pipe.Write(bytes,0,bytes.Length);}catch(Exception){}});
            int maxWait=file!=null&&File.Exists(file)?RenderDeadline:deadlineMs;
            int waitMs=Math.Min(maxWait,RemainingMs(started,deadlineMs)-100);
            if(waitMs<=0 || !child.WaitForExit(waitMs)) {ObserveFault(output);ObserveFault(error);return false;}
            int drainMs=Math.Min(250,Math.Max(50,RemainingMs(started,deadlineMs)));
            try {Task.WaitAll(new Task[]{output,error},drainMs);} catch(Exception) {}
            if(child.ExitCode!=0 || output.Status!=TaskStatus.RanToCompletion) return false;
            result=output.Result;return true;
        } catch(Exception) {return false;}
        finally {if(child!=null){try{if(!child.HasExited) child.Kill();}catch(Exception){}child.Dispose();}}
    }
    static void Signal(Process owner,string file) {
        string key=Key(owner);
        try {using (var wake=EventWaitHandle.OpenExisting("Local\\"+key+"-update")) {wake.Set();return;}}
        catch (WaitHandleCannotBeOpenedException) {}
        // A watcher outlives the callback. Inheriting even one copy of its stdout
        // pipe prevents agy from receiving EOF and completing its status redraw.
        var startup=new StartupInfo();
        startup.Size=(uint)Marshal.SizeOf(startup);
        var args=new StringBuilder(Quote(Self)+" --watch "+owner.Id+" "+owner.StartTime.ToUniversalTime().Ticks);
        ProcessInfo worker;
        const uint CreateNoWindow=0x08000000;
        if (CreateProcessW(Self,args,IntPtr.Zero,IntPtr.Zero,false,CreateNoWindow,IntPtr.Zero,null,ref startup,out worker)) {
            CloseHandle(worker.Thread);
            CloseHandle(worker.Process);
        }
    }
    static string[] Lines(string f) {
        try {using (var st=new FileStream(f,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
             using (var r=new StreamReader(st,Utf8)) return r.ReadToEnd().Split('\n');}
        catch (Exception) {return new string[0];}
    }
    static long Deadline(string[] native,string[] overlay) {
        long due;
        if (native.Length<6) return 0;
        string field=overlay.Length>=3 && overlay[0]==native[2] ? overlay[2] : native[3];
        return long.TryParse(field,out due)?due:0;
    }
    static long Now() {return (DateTime.UtcNow.Ticks-621355968000000000L)/TimeSpan.TicksPerSecond;}
    static void Paint(string[] native,string[] overlay,ref string previous) {
        if (native.Length<6 || overlay.Length<3 || native[2]!=overlay[0] || string.IsNullOrEmpty(overlay[1])) return;
        int width;if (!int.TryParse(native[0],out width)) return;
        using (var h=CreateFileW("CONOUT$",0xC0000000,3,IntPtr.Zero,3,0,IntPtr.Zero)) {
            ScreenInfo info;if (h.IsInvalid || !GetConsoleScreenBufferInfo(h,out info)) return;
            if (info.Window.Right-info.Window.Left+1!=width) return;
            var xy=new Coord();xy.X=info.Window.Left;xy.Y=info.Window.Bottom;
            var text=new StringBuilder(width+1);uint count;
            if (!ReadConsoleOutputCharacterW(h,text,(uint)width,xy,out count)) return;
            string row=text.ToString().TrimEnd(' ','\0');
            string nextPlain=Colors.Replace(overlay[1],"")+"⠀";
            if (row==nextPlain) {previous=overlay[1];return;}
            string old=Colors.Replace(native[1],"")+"⠀";
            if (row!=old && (previous==null || row!=Colors.Replace(previous,"")+"⠀")) return;
            string vt="\x1b"+"7\x1b[0m\x1b["+(info.Window.Bottom-info.Window.Top+1)+";1H\x1b[K"+overlay[1]+"⠀\x1b[0m\x1b"+"8";
            if (WriteConsoleW(h,vt,(uint)vt.Length,out count,IntPtr.Zero)) previous=overlay[1];
        }
    }
    // agy reports a copy as a status flash that replaces the custom status
    // line on the native last row for three seconds. Move it above the
    // composer, restore the status line, and fade the hint out.
    static readonly Regex CopyMessage=new Regex(@"^Copied (?:([0-9]+) characters?|[0-9]+ lines? \(([0-9]+) characters?\))(?: |$)");
    static readonly int[] CopyColor={179,186,240};
    const int CopyLifeMs=2500,CopyFadeMs=500,CopyPollMs=60,IdlePollMs=250,StatPollMs=1000;
    class Notice {
        internal bool Active,Fading;
        internal long Until,FadeAt;
        internal int Row,X,Length;
        internal string Label="";
        internal CharInfo[] Saved;
        internal int[] Background;
    }
    static long NowMs() {return DateTime.UtcNow.Ticks/TimeSpan.TicksPerMillisecond;}
    static int CopyCount(string row) {
        var m=CopyMessage.Match(row.TrimEnd(' ','\0'));
        if(!m.Success) return -1;
        var g=m.Groups[1].Success?m.Groups[1]:m.Groups[2];
        int n;return int.TryParse(g.Value,out n)?n:-1;
    }
    static string CopyLabel(int count,int width) {
        string label="copied "+count+(count==1?" char":" chars");
        if(width>=label.Length+16) label+=" to clipboard";
        string hint=" · turn off auto-copy in /config";
        if(width>=label.Length+hint.Length+3) label+=hint;
        return label;
    }
    static char[,] CopyScreen(SafeFileHandle h,ScreenInfo info) {
        int width=info.Window.Right-info.Window.Left+1,height=info.Window.Bottom-info.Window.Top+1;
        var cells=new char[height,width];var line=new StringBuilder(width+1);
        for(int y=0;y<height;y++) {
            line.Length=0;uint count;
            var at=new Coord();at.X=info.Window.Left;at.Y=(short)(info.Window.Top+y);
            if(!ReadConsoleOutputCharacterW(h,line,(uint)width,at,out count)) return null;
            string text=line.ToString();
            for(int x=0;x<width;x++) {char ch=x<text.Length?text[x]:' ';cells[y,x]=ch=='\0'?' ':ch;}
        }
        return cells;
    }
    static bool CopyDivider(char[,] screen,int row,int width) {
        int rules=0;
        for(int x=0;x<width;x++) {
            char ch=screen[row,x];
            if(ch=='─'||ch=='━') rules++;
            else if(ch!='\0'&&ch!=' ') return false;
        }
        return rules>=width-4;
    }
    static int CopyAnchor(char[,] screen,int height,int width) {
        if(screen==null||!CopyDivider(screen,height-2,width)) return -1;
        for(int y=height-4;y>=1;y--) if(screen[y+1,0]=='>'&&CopyDivider(screen,y,width)) return y-1;
        return -1;
    }
    static string CopyRow(SafeFileHandle h,ScreenInfo info) {
        int width=info.Window.Right-info.Window.Left+1;
        var text=new StringBuilder(width+1);uint count;
        var at=new Coord();at.X=info.Window.Left;at.Y=info.Window.Bottom;
        if(!ReadConsoleOutputCharacterW(h,text,(uint)width,at,out count)) return null;
        return text.ToString().TrimEnd(' ','\0');
    }
    static CharInfo[] CopyCells(SafeFileHandle h,int x,int y,int len) {
        if(len<=0) return null;
        var text=new StringBuilder(len+1);var at=new Coord();at.X=(short)x;at.Y=(short)y;uint count;
        if(!ReadConsoleOutputCharacterW(h,text,(uint)len,at,out count)) return null;
        var attrs=new ushort[len];var at2=new Coord();at2.X=(short)x;at2.Y=(short)y;
        if(!ReadConsoleOutputAttribute(h,attrs,(uint)len,at2,out count)) return null;
        string chars=text.ToString();var buffer=new CharInfo[len];
        for(int i=0;i<len;i++) {buffer[i].Char=i<chars.Length?chars[i]:' ';buffer[i].Attributes=attrs[i];}
        return buffer;
    }
    static bool CopyWrite(SafeFileHandle h,CharInfo[] buffer,int x,int y) {
        if(buffer==null||buffer.Length==0) return false;
        var text=new StringBuilder(buffer.Length);var attrs=new ushort[buffer.Length];
        for(int i=0;i<buffer.Length;i++) {text.Append(buffer[i].Char);attrs[i]=buffer[i].Attributes;}
        var at=new Coord();at.X=(short)x;at.Y=(short)y;uint count;
        bool ok=WriteConsoleOutputCharacterW(h,text.ToString(),(uint)buffer.Length,at,out count);
        var at2=new Coord();at2.X=(short)x;at2.Y=(short)y;
        return WriteConsoleOutputAttribute(h,attrs,(uint)buffer.Length,at2,out count)&&ok;
    }
    // 0 = our label, 1 = blank, 2 = something else.
    static int CopyState(CharInfo[] buffer,string label) {
        bool ours=true,blank=true;
        for(int i=0;i<buffer.Length;i++) {
            char ch=buffer[i].Char=='\0'?' ':buffer[i].Char;
            if(ch!=' ') blank=false;
            if(ch!=(i<label.Length?label[i]:' ')) ours=false;
        }
        return ours?0:(blank?1:2);
    }
    static int[] CopyBackground(SafeFileHandle h,ushort attr) {
        var info=new ScreenInfoEx();info.Colors=new uint[16];info.Size=(uint)Marshal.SizeOf(typeof(ScreenInfoEx));
        if(!GetConsoleScreenBufferInfoEx(h,ref info)) return null;
        uint color=info.Colors[(attr>>4)&0xF];
        return new[]{(int)(color&0xFF),(int)((color>>8)&0xFF),(int)((color>>16)&0xFF)};
    }
    static int[] CopyFade(int[] background,double t) {
        t=Math.Max(0,Math.Min(1,t));
        return new[]{(int)Math.Round(CopyColor[0]+(background[0]-CopyColor[0])*t),
                     (int)Math.Round(CopyColor[1]+(background[1]-CopyColor[1])*t),
                     (int)Math.Round(CopyColor[2]+(background[2]-CopyColor[2])*t)};
    }
    static void CopyDraw(SafeFileHandle h,ScreenInfo info,int anchor,string label,int[] color) {
        int width=info.Window.Right-info.Window.Left+1;
        string vt="\x1b"+"7\x1b[0m\x1b["+(anchor+1)+";"+(width-1-label.Length)+"H\x1b[K"+
                  "\x1b[38;2;"+color[0]+";"+color[1]+";"+color[2]+"m"+label+"\x1b[0m\x1b"+"8";
        uint count;WriteConsoleW(h,vt,(uint)vt.Length,out count,IntPtr.Zero);
    }
    static void CopyStatus(SafeFileHandle h,ScreenInfo info,string[] native,string[] overlay,ref string previous) {
        if(native.Length<6) return;
        int width;if(!int.TryParse(native[0],out width)) return;
        if(info.Window.Right-info.Window.Left+1!=width) return;
        string line=EffectiveLine(native,overlay);if(string.IsNullOrEmpty(line)) return;
        string vt="\x1b"+"7\x1b[0m\x1b["+(info.Window.Bottom-info.Window.Top+1)+";1H\x1b[K"+line+"⠀\x1b[0m\x1b"+"8";
        uint count;if(WriteConsoleW(h,vt,(uint)vt.Length,out count,IntPtr.Zero)) previous=line;
    }
    static void CopyEnd(SafeFileHandle h,Notice notice,bool restore) {
        if(!notice.Active) return;
        if(restore && notice.Saved!=null) {
            var buffer=CopyCells(h,notice.X,notice.Row,notice.Length);
            if(buffer!=null && CopyState(buffer,notice.Label)==0) CopyWrite(h,notice.Saved,notice.X,notice.Row);
        }
        notice.Active=false;notice.Fading=false;notice.Saved=null;
    }
    static void CopyNotice(SafeFileHandle h,string[] native,string[] overlay,Notice notice,ref string previous) {
        ScreenInfo info;if(h.IsInvalid||!GetConsoleScreenBufferInfo(h,out info)) return;
        int width=info.Window.Right-info.Window.Left+1,height=info.Window.Bottom-info.Window.Top+1;
        if(width<18||height<6) return;
        long now=NowMs();
        string row=CopyRow(h,info);int count=row==null?-1:CopyCount(row);
        if(count>=0) {
            int anchor=CopyAnchor(CopyScreen(h,info),height,width);
            string label=anchor<0?null:CopyLabel(count,width);
            int x=label==null?-1:width-2-label.Length;
            if(x<0) {CopyEnd(h,notice,true);return;}
            int y=info.Window.Top+anchor;
            if(notice.Active&&(notice.Row!=y||notice.X!=x)) CopyEnd(h,notice,true);
            var buffer=CopyCells(h,x,y,width-x);
            if(buffer==null) return;
            int state=notice.Active?CopyState(buffer,notice.Label):1;
            if(state==2) {CopyEnd(h,notice,true);return;}
            if(!notice.Active||state==1) notice.Saved=buffer;
            notice.Active=true;notice.Fading=false;notice.Label=label;notice.Row=y;notice.X=x;
            notice.Length=width-x;notice.Until=now+CopyLifeMs;
            notice.Background=CopyBackground(h,notice.Saved[0].Attributes);
            CopyStatus(h,info,native,overlay,ref previous);
            CopyDraw(h,info,anchor,label,CopyColor);
            return;
        }
        if(!notice.Active) return;
        if(now<notice.Until) {
            var buffer=CopyCells(h,notice.X,notice.Row,notice.Length);
            if(buffer==null) {CopyEnd(h,notice,false);return;}
            int state=CopyState(buffer,notice.Label);
            if(state==2) {CopyEnd(h,notice,false);return;}
            if(state==1) {notice.Saved=buffer;CopyDraw(h,info,notice.Row-info.Window.Top,notice.Label,CopyColor);}
            return;
        }
        if(!notice.Fading) {notice.Fading=true;notice.FadeAt=now;}
        double t=(now-notice.FadeAt)/(double)CopyFadeMs;
        if(t<1&&notice.Background!=null) {
            var buffer=CopyCells(h,notice.X,notice.Row,notice.Length);
            int state=buffer==null?2:CopyState(buffer,notice.Label);
            if(state==2) {CopyEnd(h,notice,false);return;}
            CopyDraw(h,info,notice.Row-info.Window.Top,notice.Label,CopyFade(notice.Background,t));
            return;
        }
        CopyEnd(h,notice,true);
    }
    static string SettingsArguments(Process owner) {
        var args=new List<string>();
        try {
            using(var item=new ManagementObject("Win32_Process.Handle='"+owner.Id+"'")) {
                string command=(string)item["CommandLine"];if(string.IsNullOrEmpty(command)) return "";
                int n;IntPtr vector=CommandLineToArgvW(command,out n);if(vector==IntPtr.Zero) return "";
                try {
                    for(int i=1;i<n;i++) {
                        string arg=Marshal.PtrToStringUni(Marshal.ReadIntPtr(vector,i*IntPtr.Size));
                        if ((arg=="--settings" || arg=="-settings") && i+1<n) {
                            args.Add("--settings");args.Add(Quote(Marshal.PtrToStringUni(Marshal.ReadIntPtr(vector,(++i)*IntPtr.Size))));
                        } else if(arg.StartsWith("--settings=") || arg.StartsWith("-settings=")) args.Add(Quote(arg));
                    }
                } finally {LocalFree(vector);}
            }
        } catch(Exception) {return "";}
        return string.Join(" ",args.ToArray());
    }
    static string OwnerExecutable(Process owner) {
        IntPtr handle=OpenProcess(0x1000,false,(uint)owner.Id);
        if (handle!=IntPtr.Zero) {
            try {
                uint size=32768;
                var path=new StringBuilder((int)size);
                if (QueryFullProcessImageNameW(handle,0,path,ref size) && size>0) return path.ToString();
            } finally {CloseHandle(handle);}
        }
        return owner.MainModule.FileName;
    }
    static void FileStamp(string path,out long tick,out long len) {
        tick=0;len=-1;
        if(string.IsNullOrEmpty(path)) return;
        try {
            var info=new FileInfo(path);
            if(info.Exists) {tick=info.LastWriteTimeUtc.Ticks;len=info.Length;}
        } catch(Exception) {}
    }
    static void RunWorker(string args,string file,int timeoutMs) {
        var info=new ProcessStartInfo(NodeExe(),args);
        info.UseShellExecute=false;info.CreateNoWindow=true;
        info.RedirectStandardInput=true;info.RedirectStandardOutput=true;info.RedirectStandardError=true;
        info.EnvironmentVariables["AGY_STATUS_BAR_WINDOWS_FILE"]=file;
        using(var job=Process.Start(info)) {
            if(job==null) return;
            try {job.StandardInput.Close();} catch(Exception) {}
            job.OutputDataReceived+=delegate(object s,DataReceivedEventArgs e) {};
            job.ErrorDataReceived+=delegate(object s,DataReceivedEventArgs e) {};
            job.BeginOutputReadLine();
            job.BeginErrorReadLine();
            if(!job.WaitForExit(timeoutMs)) {try {job.Kill();} catch(Exception) {}}
        }
    }
    // Persistent warm Node.js worker shared by live callbacks (via named pipe) and
    // local transcript/quota refreshes. Eliminates repeated Node.js cold starts on
    // Windows while auto-restarting whenever statusline.mjs or node-path.txt changes.
    sealed class WarmWorker : IDisposable {
        readonly string file;
        readonly object gate=new object();
        readonly object launchGate=new object();
        Process child;
        StreamWriter stdin;
        StreamReader stdout;
        string workerExe;
        long scriptTick;
        long scriptLen=-1;
        bool disposed;

        // Prewarm state is protected strictly by launchGate (never acquires gate)
        // to preserve a strict lock order: gate -> launchGate.
        Process prewarmChild;
        StreamWriter prewarmStdin;
        StreamReader prewarmStdout;
        ManualResetEventSlim prewarmDone;
        string prewarmExe;
        long prewarmTick;
        long prewarmLen=-1;
        bool prewarmReady;

        internal WarmWorker(string file) {this.file=file;}

        static void KillProcess(Process p,bool wait=false) {
            if(p==null) return;
            try {if(!p.HasExited) {p.Kill();if(wait) p.WaitForExit(200);}} catch(Exception) {}
            try {p.Dispose();} catch(Exception) {}
        }

        static bool Spawn(string exe,string file,int timeoutMs,Action<Process> onStarted,out Process proc,out StreamWriter writer,out StreamReader reader) {
            proc=null;writer=null;reader=null;
            var sw=Stopwatch.StartNew();
            Process p=null;
            try {
                var info=new ProcessStartInfo(exe,Quote(Script)+" --serve");
                info.UseShellExecute=false;info.CreateNoWindow=true;
                info.RedirectStandardInput=true;info.RedirectStandardOutput=true;info.RedirectStandardError=true;
                info.StandardOutputEncoding=Utf8;info.StandardErrorEncoding=Utf8;
                info.EnvironmentVariables["AGY_STATUS_BAR_WINDOWS_FILE"]=file;
                p=Process.Start(info);
                if(p==null) return false;
                if(onStarted!=null) onStarted(p);
                p.ErrorDataReceived+=delegate(object s,DataReceivedEventArgs e) {};
                p.BeginErrorReadLine();
                var w=new StreamWriter(p.StandardInput.BaseStream,Utf8);
                w.AutoFlush=true;
                var r=p.StandardOutput;
                int left=RemainingMs(sw,timeoutMs);
                if(left<=0) {KillProcess(p);return false;}
                Task<string> readyTask=r.ReadLineAsync();
                if(!readyTask.Wait(left) || readyTask.Status!=TaskStatus.RanToCompletion || readyTask.Result!="READY") {
                    ObserveFault(readyTask);
                    try {w.Dispose();} catch(Exception) {}
                    KillProcess(p);
                    return false;
                }
                proc=p;writer=w;reader=r;
                return true;
            } catch(Exception) {
                KillProcess(p);
                return false;
            }
        }

        internal void Prewarm() {
            string exe=NodeExe();
            long tick,len;FileStamp(Script,out tick,out len);
            ManualResetEventSlim done;
            lock(launchGate) {
                if(disposed || prewarmDone!=null) return;
                done=new ManualResetEventSlim(false);
                prewarmDone=done;
                prewarmExe=exe;prewarmTick=tick;prewarmLen=len;
                prewarmReady=false;
            }
            Process p;StreamWriter w;StreamReader r;
            bool ok=Spawn(exe,file,WarmPrewarmTimeoutMs,delegate(Process started) {
                lock(launchGate) {
                    if(disposed || prewarmDone!=done) {KillProcess(started);return;}
                    prewarmChild=started;
                }
            },out p,out w,out r);
            lock(launchGate) {
                if(ok && !disposed && prewarmDone==done) {
                    prewarmChild=p;prewarmStdin=w;prewarmStdout=r;prewarmReady=true;
                } else {
                    if(w!=null) {try {w.Dispose();} catch(Exception) {}}
                    KillProcess(p);
                    if(prewarmDone==done) prewarmChild=null;
                }
                done.Set();
            }
        }

        void KillWorkerLocked(bool wait=false) {
            if(stdin!=null) {try {stdin.Dispose();} catch(Exception) {} stdin=null;}
            stdout=null;
            if(child!=null) {KillProcess(child,wait);child=null;}
            workerExe=null;scriptTick=0;scriptLen=-1;
        }

        void ClaimCompletedPrewarmLocked(string exe,long tick,long len) {
            Process p=null;StreamWriter w=null;StreamReader r=null;
            bool match=false;
            lock(launchGate) {
                if(prewarmDone==null || !prewarmDone.IsSet) return;
                if(prewarmReady && prewarmChild!=null) {
                    p=prewarmChild;w=prewarmStdin;r=prewarmStdout;
                    match=string.Equals(prewarmExe,exe,StringComparison.OrdinalIgnoreCase) && prewarmTick==tick && prewarmLen==len;
                }
                prewarmChild=null;prewarmStdin=null;prewarmStdout=null;prewarmReady=false;
                try {prewarmDone.Dispose();} catch(Exception) {}
                prewarmDone=null;
            }
            if(p!=null) {
                if(match && !disposed && child==null && !p.HasExited) {
                    child=p;stdin=w;stdout=r;workerExe=exe;scriptTick=tick;scriptLen=len;
                } else {
                    if(w!=null) {try {w.Dispose();} catch(Exception) {}}
                    KillProcess(p);
                }
            }
        }

        bool EnsureReadyLocked(int timeoutMs,Stopwatch sw) {
            if(disposed) return false;
            string exe=NodeExe();
            long tick,len;FileStamp(Script,out tick,out len);
            ClaimCompletedPrewarmLocked(exe,tick,len);
            if(child!=null) {
                bool alive=false;
                try {alive=!child.HasExited;} catch(Exception) {}
                if(alive && string.Equals(workerExe,exe,StringComparison.OrdinalIgnoreCase) && scriptTick==tick && scriptLen==len) {
                    return true;
                }
                KillWorkerLocked();
            }
            ManualResetEventSlim waitPrewarm=null;
            Process obsoletePrewarm=null;
            lock(launchGate) {
                if(prewarmDone!=null && !prewarmDone.IsSet) {
                    bool same=string.Equals(prewarmExe,exe,StringComparison.OrdinalIgnoreCase) && prewarmTick==tick && prewarmLen==len;
                    if(same) {
                        waitPrewarm=prewarmDone;
                    } else {
                        obsoletePrewarm=prewarmChild;
                        prewarmChild=null;
                        prewarmDone=null;
                    }
                }
            }
            if(obsoletePrewarm!=null) KillProcess(obsoletePrewarm);
            if(waitPrewarm!=null) {
                int left=RemainingMs(sw,timeoutMs);
                if(left<=0) return false;
                try {if(!waitPrewarm.Wait(left)) return false;} catch(Exception) {return false;}
                ClaimCompletedPrewarmLocked(exe,tick,len);
                if(child!=null) {
                    bool alive=false;
                    try {alive=!child.HasExited;} catch(Exception) {}
                    if(alive) return true;
                    KillWorkerLocked();
                }
            }
            int spawnBudget=RemainingMs(sw,timeoutMs);
            if(spawnBudget<100) return false;
            Process p;StreamWriter w;StreamReader r;
            if(!Spawn(exe,file,spawnBudget,null,out p,out w,out r)) return false;
            if(disposed) {
                if(w!=null) {try {w.Dispose();} catch(Exception) {}}
                KillProcess(p);
                return false;
            }
            child=p;stdin=w;stdout=r;workerExe=exe;scriptTick=tick;scriptLen=len;
            return true;
        }

        internal bool Render(string payload,int timeoutMs,out string result) {
            result=null;
            var sw=Stopwatch.StartNew();
            bool entered=false;
            try {
                entered=Monitor.TryEnter(gate,timeoutMs);
                if(!entered || disposed) return false;
                if(!EnsureReadyLocked(timeoutMs,sw)) return false;
                int left=RemainingMs(sw,timeoutMs);
                if(left<=0) return false;
                stdin.WriteLine("R "+Convert.ToBase64String(Utf8.GetBytes(payload)));
                Task<string> lineTask=stdout.ReadLineAsync();
                if(!lineTask.Wait(left)) {
                    ObserveFault(lineTask);
                    KillWorkerLocked();
                    return false;
                }
                if(lineTask.Status!=TaskStatus.RanToCompletion) {KillWorkerLocked();return false;}
                string resp=lineTask.Result;
                if(resp==null) {KillWorkerLocked();return false;}
                if(resp.StartsWith("OK ")) {
                    result=Utf8.GetString(Convert.FromBase64String(resp.Substring(3)));
                    return true;
                }
                if(resp=="ERR") return false;
                KillWorkerLocked();
                return false;
            } catch(Exception) {
                if(entered) KillWorkerLocked();
                return false;
            } finally {
                if(entered) Monitor.Exit(gate);
            }
        }

        internal bool RefreshLocal(int timeoutMs) {
            var sw=Stopwatch.StartNew();
            bool entered=false;
            try {
                entered=Monitor.TryEnter(gate,timeoutMs);
                if(!entered || disposed) return false;
                if(!EnsureReadyLocked(timeoutMs,sw)) return false;
                int left=RemainingMs(sw,timeoutMs);
                if(left<=0) return false;
                stdin.WriteLine("L");
                Task<string> lineTask=stdout.ReadLineAsync();
                if(!lineTask.Wait(left)) {
                    ObserveFault(lineTask);
                    KillWorkerLocked();
                    return false;
                }
                if(lineTask.Status!=TaskStatus.RanToCompletion) {KillWorkerLocked();return false;}
                string resp=lineTask.Result;
                if(resp=="OK") return true;
                if(resp=="ERR") return false;
                KillWorkerLocked();
                return false;
            } catch(Exception) {
                if(entered) KillWorkerLocked();
                return false;
            } finally {
                if(entered) Monitor.Exit(gate);
            }
        }

        public void Dispose() {
            Process pPrewarm=null;StreamWriter wPrewarm=null;ManualResetEventSlim donePrewarm=null;
            lock(launchGate) {
                disposed=true;
                pPrewarm=prewarmChild;wPrewarm=prewarmStdin;donePrewarm=prewarmDone;
                prewarmChild=null;prewarmStdin=null;prewarmStdout=null;prewarmReady=false;prewarmDone=null;
            }
            if(wPrewarm!=null) {try {wPrewarm.Dispose();} catch(Exception) {}}
            KillProcess(pPrewarm,true);
            if(donePrewarm!=null) {try {donePrewarm.Set();} catch(Exception) {}}
            // Interrupt any active worker outside gate first so Dispose cannot stall on a hung script.
            Process active=child;
            if(active!=null) {try {if(!active.HasExited) active.Kill();} catch(Exception) {}}
            lock(gate) {KillWorkerLocked(true);}
        }
    }
    static PipeSecurity CurrentUserPipeSecurity() {
        var sec=new PipeSecurity();
        using(var id=WindowsIdentity.GetCurrent()) {
            if(id!=null && id.User!=null) {
                sec.AddAccessRule(new PipeAccessRule(id.User,PipeAccessRights.FullControl,AccessControlType.Allow));
            }
        }
        return sec;
    }
    static void HandlePipeClient(NamedPipeServerStream conn,WarmWorker worker) {
        using(conn) {
            try {
                byte[] hdr=new byte[8];
                if(!ReadExact(conn,hdr,8)) return;
                int timeoutMs=BitConverter.ToInt32(hdr,0);
                int payloadLen=BitConverter.ToInt32(hdr,4);
                if(payloadLen<=0 || payloadLen>4*1024*1024) return;
                byte[] payloadBytes=new byte[payloadLen];
                if(!ReadExact(conn,payloadBytes,payloadLen)) return;
                int clampedTimeout=Math.Max(100,Math.Min(RenderDeadline,timeoutMs));
                string payload=Utf8.GetString(payloadBytes);
                string rendered;
                if(worker.Render(payload,clampedTimeout,out rendered) && rendered!=null) {
                    byte[] outBytes=Utf8.GetBytes(rendered);
                    byte[] resp=new byte[5+outBytes.Length];
                    resp[0]=1;
                    Buffer.BlockCopy(BitConverter.GetBytes(outBytes.Length),0,resp,1,4);
                    Buffer.BlockCopy(outBytes,0,resp,5,outBytes.Length);
                    conn.Write(resp,0,resp.Length);
                } else {
                    conn.WriteByte(0);
                }
                conn.Flush();
            } catch(Exception) {}
        }
    }
    static void ServePipe(string pipeName,WarmWorker worker,ManualResetEvent stopEvent) {
        var security=CurrentUserPipeSecurity();
        while(!stopEvent.WaitOne(0)) {
            NamedPipeServerStream server=null;
            try {
                server=new NamedPipeServerStream(
                    pipeName,
                    PipeDirection.InOut,
                    8,
                    PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous,
                    65536,
                    65536,
                    security);
                IAsyncResult ar=server.BeginWaitForConnection(null,null);
                int hit=WaitHandle.WaitAny(new WaitHandle[]{stopEvent,ar.AsyncWaitHandle});
                if(hit==0) {server.Dispose();break;}
                server.EndWaitForConnection(ar);
                NamedPipeServerStream conn=server;
                server=null;
                ThreadPool.QueueUserWorkItem(delegate(object _) {HandlePipeClient(conn,worker);});
            } catch(Exception) {
                if(server!=null) {try {server.Dispose();} catch(Exception) {}}
                if(stopEvent.WaitOne(50)) break;
            }
        }
    }
    static void RefreshLocal(WarmWorker worker,string file) {
        if(worker!=null && worker.RefreshLocal(4000)) return;
        string args=Quote(Script)+" --refresh-local";
        RunWorker(args,file,4000);
    }
    static void Renew(string ownerExe,string settingsArgs,string file) {
        if(string.IsNullOrEmpty(ownerExe)) return;
        string args=Quote(Script)+" --refresh-expired "+Quote(ownerExe)+(settingsArgs.Length>0?" "+settingsArgs:"");
        RunWorker(args,file,24000);
    }
    static void Watch(Process owner) {
        string key=Key(owner),dir=Path.Combine(Path.GetTempPath(),key),file=Path.Combine(dir,"footer");
        bool own;
        using(var single=new Mutex(true,"Local\\"+key+"-watcher",out own)) {
            if (!own) return;
            try {
                using(var wake=new EventWaitHandle(false,EventResetMode.AutoReset,"Local\\"+key+"-update"))
                using(var exited=new EventWaitHandle(false,EventResetMode.ManualReset))
                using(var stopPipe=new ManualResetEvent(false))
                using(var worker=new WarmWorker(file)) {
                    exited.SafeWaitHandle=new SafeWaitHandle(owner.Handle,false);
                    string ownerExe="";
                    try {ownerExe=OwnerExecutable(owner);} catch(Exception) {}
                    string settingsArgs=SettingsArguments(owner);
                    var pipeThread=new Thread(delegate() {ServePipe(PipeName(key),worker,stopPipe);});
                    pipeThread.IsBackground=true;
                    pipeThread.Start();
                    ThreadPool.QueueUserWorkItem(delegate(object _) {try {worker.Prewarm();} catch(Exception) {}});
                    FreeConsole();AttachConsole((uint)owner.Id);
                    SafeFileHandle console=null;
                    try {console=CreateFileW("CONOUT$",0xC0000000,3,IntPtr.Zero,3,0,IntPtr.Zero);} catch(Exception) {}
                    var notice=new Notice();
                    var waits=new WaitHandle[]{exited,wake};long lastDue=0,retryAt=0;int backoff=30;
                    int jitter=new Random(owner.Id^Environment.TickCount).Next(0,3);
                    string previous=null,lastKey=null;
                    string watchedTranscript="",watchedQuota="";
                    long transcriptTick=0,transcriptLen=-1,quotaTick=0,quotaLen=-1;
                    long lastStatMs=0,lastLocalMs=0;
                    string[] native=new string[0],overlay=new string[0];
                    bool needReload=true;
                    bool isSharedQuota=false;
                    string pollQuota="";
                    long due=0;
                    try {
                    while (!owner.HasExited) {
                        if (needReload) {
                            needReload=false;
                            native=Lines(file);overlay=Lines(file+".renewed");
                            if (native.Length>=6) {
                                string curKey=native[2];
                                if (curKey!=lastKey) {
                                    lastKey=curKey;previous=null;
                                    string tPath=native.Length>=7 ? native[6].Trim() : "";
                                    string qPath=native.Length>=8 ? native[7].Trim() : "";
                                    watchedTranscript=tPath;
                                    watchedQuota=qPath;
                                    // A native render just inspected the transcript and shared quota;
                                    // sync stamps immediately so we don't fire a redundant local refresh.
                                    FileStamp(watchedTranscript,out transcriptTick,out transcriptLen);
                                    FileStamp(watchedQuota,out quotaTick,out quotaLen);
                                    lastLocalMs=NowMs();
                                }
                            }
                            isSharedQuota=!string.IsNullOrEmpty(watchedQuota) &&
                                !string.Equals(watchedQuota,file+".quota",StringComparison.OrdinalIgnoreCase);
                            pollQuota=isSharedQuota ? watchedQuota : "";
                            due=Deadline(native,overlay);
                            if (due!=lastDue) {lastDue=due;retryAt=0;backoff=30;}
                        }
                        long now=Now();
                        long targetDue=due>0 ? Math.Max(due+(isSharedQuota?jitter:0),retryAt) : 0;
                        if(due>0 && targetDue<=now) {
                            retryAt=now+backoff;backoff=Math.Min(600,backoff*2);
                            try {Renew(ownerExe,settingsArgs,file);} catch(Exception) {}
                            if(owner.HasExited) break;
                            FileStamp(pollQuota,out quotaTick,out quotaLen);
                            overlay=Lines(file+".renewed");native=Lines(file);
                            if (native.Length>=6 && native[2]!=lastKey) needReload=true;
                            due=Deadline(native,overlay);
                            if (due!=lastDue) {lastDue=due;retryAt=0;backoff=30;}
                            Paint(native,overlay,ref previous);
                            continue;
                        }
                        long nowMs=NowMs();
                        if((!string.IsNullOrEmpty(watchedTranscript)||!string.IsNullOrEmpty(pollQuota)) && nowMs-lastStatMs>=StatPollMs) {
                            lastStatMs=nowMs;
                            long tTick,tLen,qTick,qLen;
                            FileStamp(watchedTranscript,out tTick,out tLen);
                            FileStamp(pollQuota,out qTick,out qLen);
                            bool dirty=(!string.IsNullOrEmpty(watchedTranscript)&&(tTick!=transcriptTick||tLen!=transcriptLen)) ||
                                (!string.IsNullOrEmpty(pollQuota)&&(qTick!=quotaTick||qLen!=quotaLen));
                            if(dirty && nowMs-lastLocalMs>=LocalDebounceMs) {
                                transcriptTick=tTick;transcriptLen=tLen;quotaTick=qTick;quotaLen=qLen;
                                lastLocalMs=nowMs;
                                try {RefreshLocal(worker,file);} catch(Exception) {}
                                if(owner.HasExited) break;
                                overlay=Lines(file+".renewed");native=Lines(file);
                                if (native.Length>=6 && native[2]!=lastKey) needReload=true;
                                due=Deadline(native,overlay);
                                if (due!=lastDue) {lastDue=due;retryAt=0;backoff=30;}
                                Paint(native,overlay,ref previous);
                                continue;
                            }
                        }
                        // Re-check wall time and local transcript/shared-quota files without any idle network calls.
                        int timeout=due==0 ? Timeout.Infinite : (int)(Math.Max(1,Math.Min(60,targetDue-now))*1000);
                        if(!string.IsNullOrEmpty(watchedTranscript)||!string.IsNullOrEmpty(pollQuota)) {
                            if(timeout<0||timeout>StatPollMs) timeout=StatPollMs;
                        }
                        if(console!=null&&!console.IsInvalid) {
                            int poll=notice.Active?CopyPollMs:IdlePollMs;
                            if(timeout<0||timeout>poll) timeout=poll;
                        }
                        int wait=WaitHandle.WaitAny(waits,timeout);
                        if(wait==0) break;
                        if(wait==1) {
                            needReload=true;
                            if(!notice.Active) continue;
                        }
                        if(console!=null&&!console.IsInvalid) {try {CopyNotice(console,native,overlay,notice,ref previous);} catch(Exception) {}}
                    }
                    } finally {
                        stopPipe.Set();
                        try {pipeThread.Join(500);} catch(Exception) {}
                        if(console!=null) console.Dispose();
                    }
                }
            } finally {
                try {if(Directory.Exists(dir)) Directory.Delete(dir,true);} catch(Exception) {}
                single.ReleaseMutex();
            }
        }
    }
    static int Main(string[] args) {
        var started=Stopwatch.StartNew();
        try {
            if(args.Length==3 && args[0]=="--watch") {
                using(var owner=Process.GetProcessById(int.Parse(args[1]))) {
                    if(owner.StartTime.ToUniversalTime().Ticks==long.Parse(args[2])) Watch(owner);
                }
            } else {
                string input=ReadInput(started,InputDeadline);
                Process owner=null;string file=null;string key=null;
                try {
                    owner=Owner();
                    if(owner!=null) {
                        key=Key(owner);
                        var dir=Path.Combine(Path.GetTempPath(),key);
                        Directory.CreateDirectory(dir);
                        file=Path.Combine(dir,"footer");
                    }
                } catch(Exception) {file=null;key=null;}
                int budget=file==null?StandaloneDeadline:(File.Exists(file)?TotalDeadline:ColdFirstDeadline);
                string result=null;
                if(input!=null) {
                    PipeStatus pipeStatus=PipeStatus.Unavailable;
                    if(key!=null) pipeStatus=TryPipeRender(key,input,started,budget,out result);
                    if(pipeStatus==PipeStatus.Unavailable) {
                        if(!Render(input,file,started,budget,out result)) result=null;
                    }
                }
                if(result==null) result=Cached(file);
                if(result==null) {if(owner!=null) owner.Dispose();return 1;}
                if(file!=null && result.EndsWith("⠀")) {try {Signal(owner,file);}catch(Exception){}}
                if(owner!=null) owner.Dispose();
                byte[] bytes=Utf8.GetBytes(result);var stdout=Console.OpenStandardOutput();stdout.Write(bytes,0,bytes.Length);
            }
            return 0;
        } catch(Exception) {return 1;}
    }
}
