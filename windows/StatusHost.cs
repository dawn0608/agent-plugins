using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32.SafeHandles;

internal static class StatusHost {
    static readonly string Self = Assembly.GetExecutingAssembly().Location;
    static readonly string Core = Path.Combine(Path.GetDirectoryName(Self), "agy-render.exe");
    static readonly Encoding Utf8 = new UTF8Encoding(false);
    static readonly Regex Colors = new Regex("\x1b\\[[0-9;]*m");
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
    [DllImport("kernel32.dll")] static extern SafeFileHandle CreateToolhelp32Snapshot(uint flags,uint pid);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32FirstW(SafeFileHandle h,ref ProcessEntry e);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32NextW(SafeFileHandle h,ref ProcessEntry e);
    [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll")] static extern bool FreeConsole();
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern SafeFileHandle CreateFileW(string file,uint access,uint share,IntPtr sa,uint disposition,uint flags,IntPtr template);
    [DllImport("kernel32.dll")] static extern bool GetConsoleScreenBufferInfo(SafeFileHandle h,out ScreenInfo s);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool ReadConsoleOutputCharacterW(SafeFileHandle h,StringBuilder text,uint len,Coord p,out uint count);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool WriteConsoleW(SafeFileHandle h,string s,uint len,out uint count,IntPtr unused);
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

    static Process Owner() {
        var entries = new Dictionary<uint,ProcessEntry>();
        using (var snap=CreateToolhelp32Snapshot(2,0)) {
            var e=new ProcessEntry(); e.size=(uint)Marshal.SizeOf(e);
            if (snap.IsInvalid || !Process32FirstW(snap,ref e)) return null;
            do { entries[e.pid]=e; } while (Process32NextW(snap,ref e));
        }
        uint pid=(uint)Process.GetCurrentProcess().Id;
        for (int i=0;i<12;i++) {
            ProcessEntry e;
            if (!entries.TryGetValue(pid,out e)) break;
            if (string.Equals(e.exe,"agy.exe",StringComparison.OrdinalIgnoreCase)) return Process.GetProcessById((int)pid);
            pid=e.parent;
        }
        return null;
    }
    static string Quote(string value) {
        return "\"" + Regex.Replace(Regex.Replace(value, "(\\\\*)\"", "$1$1\\\""), "(\\\\+)$", "$1$1") + "\"";
    }
    static string Key(Process owner) {return "agy-footer-"+owner.Id+"-"+owner.StartTime.ToUniversalTime().Ticks;}
    static string Render(string input,string file) {
        var info=new ProcessStartInfo(Core);
        info.UseShellExecute=false;info.CreateNoWindow=true;info.RedirectStandardInput=true;info.RedirectStandardOutput=true;
        info.StandardOutputEncoding=Utf8;
        if (file!=null) info.EnvironmentVariables["AGY_WINDOWS_FOOTER_FILE"]=file;
        else info.EnvironmentVariables.Remove("AGY_WINDOWS_FOOTER_FILE");
        using (var child=Process.Start(info)) {
            byte[] bytes=Utf8.GetBytes(input);
            using (var pipe=child.StandardInput.BaseStream) {pipe.Write(bytes,0,bytes.Length);}
            string result=child.StandardOutput.ReadToEnd();child.WaitForExit();
            if (child.ExitCode!=0) throw new IOException("renderer exit " + child.ExitCode);
            return result;
        }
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
        catch (IOException) {return new string[0];}
    }
    static long Deadline(string[] native,string[] overlay) {
        long due;
        if (native.Length<6) return 0;
        string field=overlay.Length>=3 && overlay[0]==native[2] ? overlay[2] : native[3];
        return long.TryParse(field,out due)?due:0;
    }
    static long Now() {return (DateTime.UtcNow.Ticks-621355968000000000L)/TimeSpan.TicksPerSecond;}
    static void Paint(string[] native,string[] overlay,string previous) {
        if (native.Length<6 || overlay.Length<3 || native[2]!=overlay[0]) return;
        int width;if (!int.TryParse(native[0],out width)) return;
        using (var h=CreateFileW("CONOUT$",0xC0000000,3,IntPtr.Zero,3,0,IntPtr.Zero)) {
            ScreenInfo info;if (h.IsInvalid || !GetConsoleScreenBufferInfo(h,out info)) return;
            if (info.Window.Right-info.Window.Left+1!=width) return;
            var xy=new Coord();xy.X=info.Window.Left;xy.Y=info.Window.Bottom;
            var text=new StringBuilder(width+1);uint count;
            if (!ReadConsoleOutputCharacterW(h,text,(uint)width,xy,out count)) return;
            string row=text.ToString().TrimEnd(' ','\0');
            string old=Colors.Replace(native[1],"")+"⠀";
            if (row!=old && (previous==null || row!=Colors.Replace(previous,"")+"⠀")) return;
            string vt="\x1b"+"7\x1b["+(info.Window.Bottom-info.Window.Top+1)+";1H"+overlay[1]+"⠀\x1b[0m\x1b"+"8";
            WriteConsoleW(h,vt,(uint)vt.Length,out count,IntPtr.Zero);
        }
    }
    static string SettingsArguments(Process owner) {
        var args=new List<string>();
        using(var item=new ManagementObject("Win32_Process.Handle='"+owner.Id+"'")) {
            string command=(string)item["CommandLine"];if(string.IsNullOrEmpty(command)) throw new InvalidOperationException();
            int n;IntPtr vector=CommandLineToArgvW(command,out n);if(vector==IntPtr.Zero) throw new InvalidOperationException();
            try {
                for(int i=1;i<n;i++) {
                    string arg=Marshal.PtrToStringUni(Marshal.ReadIntPtr(vector,i*IntPtr.Size));
                    if ((arg=="--settings" || arg=="-settings") && i+1<n) {
                        args.Add("--settings");args.Add(Quote(Marshal.PtrToStringUni(Marshal.ReadIntPtr(vector,(++i)*IntPtr.Size))));
                    } else if(arg.StartsWith("--settings=") || arg.StartsWith("-settings=")) args.Add(Quote(arg));
                }
            } finally {LocalFree(vector);}
        }
        return string.Join(" ",args.ToArray());
    }
    static void Renew(Process owner,string file) {
        string args="--refresh-expired "+Quote(owner.MainModule.FileName)+" "+SettingsArguments(owner);
        var info=new ProcessStartInfo(Core,args);info.UseShellExecute=false;info.CreateNoWindow=true;
        info.EnvironmentVariables["AGY_WINDOWS_FOOTER_FILE"]=file;
        using(var job=Process.Start(info)) {if(!job.WaitForExit(24000)) try {job.Kill();} catch(InvalidOperationException) {}}
    }
    static void Watch(Process owner) {
        string key=Key(owner),dir=Path.Combine(Path.GetTempPath(),key),file=Path.Combine(dir,"footer");
        bool own;
        using(var single=new Mutex(true,"Local\\"+key+"-watcher",out own)) {
            if (!own) return;
            try {
                using(var wake=new EventWaitHandle(false,EventResetMode.AutoReset,"Local\\"+key+"-update"))
                using(var exited=new EventWaitHandle(false,EventResetMode.ManualReset)) {
                    exited.SafeWaitHandle=new SafeWaitHandle(owner.Handle,false);
                    FreeConsole();AttachConsole((uint)owner.Id);
                    var waits=new WaitHandle[]{exited,wake};long lastDue=0,retryAt=0;int backoff=30;
                    string previous=null;
                    while (!owner.HasExited) {
                        var native=Lines(file);var overlay=Lines(file+".renewed");
                        long due=Deadline(native,overlay),now=Now();
                        if (due!=lastDue) {lastDue=due;retryAt=0;backoff=30;}
                        if(due>0 && Math.Max(due,retryAt)<=now) {
                            retryAt=now+backoff;backoff=Math.Min(300,backoff*2);
                            try {Renew(owner,file);} catch(Exception) {}
                            if(owner.HasExited) break;
                            overlay=Lines(file+".renewed");native=Lines(file);
                            Paint(native,overlay,previous);
                            if(overlay.Length>=3 && native.Length>=6 && native[2]==overlay[0]) previous=overlay[1];
                            continue;
                        }
                        // Re-check wall time after sleep, without any idle network calls.
                        int timeout=due==0 ? Timeout.Infinite : (int)(Math.Max(1,Math.Min(60,Math.Max(due,retryAt)-now))*1000);
                        if(WaitHandle.WaitAny(waits,timeout)==0) break;
                    }
                }
            } finally {
                foreach(var name in new[]{"footer","footer.quota","footer.renewed"}) {try {File.Delete(Path.Combine(dir,name));}catch(IOException){}}
                try {Directory.Delete(dir);}catch(IOException){}
                single.ReleaseMutex();
            }
        }
    }
    static int Main(string[] args) {
        try {
            if(args.Length==3 && args[0]=="--watch") {
                using(var owner=Process.GetProcessById(int.Parse(args[1]))) {
                    if(owner.StartTime.ToUniversalTime().Ticks==long.Parse(args[2])) Watch(owner);
                }
            } else {
                string input;using(var r=new StreamReader(Console.OpenStandardInput(),Utf8)) input=r.ReadToEnd();
                Process owner=null;string file=null;
                try {
                    owner=Owner();
                    if(owner!=null) {var dir=Path.Combine(Path.GetTempPath(),Key(owner));Directory.CreateDirectory(dir);file=Path.Combine(dir,"footer");}
                } catch(Exception) {file=null;}
                string result=Render(input,file);
                if(file!=null && result.EndsWith("⠀")) {try {Signal(owner,file);}catch(Exception){}}
                if(owner!=null) owner.Dispose();
                byte[] bytes=Utf8.GetBytes(result);var stdout=Console.OpenStandardOutput();stdout.Write(bytes,0,bytes.Length);
            }
            return 0;
        } catch(Exception) {return 1;}
    }
}
