// The fixture runs under the host application's process name so the real status
// callback discovers it and scopes its cache/timer exactly as in a live session.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;

class WindowsSession {
    static int Main(string[] args) {
        try { return Run(args); }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
    static int Run(string[] args) {
        string here = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        string requests = Path.Combine(here, "requests");
        if (Array.IndexOf(args, "usage") >= 0) {
            File.AppendAllText(requests, "lookup\n");
            Console.Write("{\"command\":{\"data\":{\"groups\":[{\"buckets\":[{\"id\":\"gemini-5h\",\"remaining_fraction\":0.91},{\"id\":\"gemini-weekly\",\"remaining_fraction\":0.83}]}]}}}");
            return 0;
        }
        using (var self = Process.GetCurrentProcess()) {
            string owner = "agy-status-bar-" + self.Id + "-" + self.StartTime.ToUniversalTime().Ticks;
            string cache = Path.Combine(Path.GetTempPath(), owner, "footer");
            string at = DateTime.UtcNow.AddSeconds(4).ToString("yyyy-MM-ddTHH:mm:ssZ");
            string data = "{\"terminal_width\":100,\"model\":{\"id\":\"Gemini\"},\"context_window\":{\"context_window_size\":100,\"used_percentage\":72},\"quota\":{\"gemini-5h\":{\"remaining_fraction\":0.2,\"reset_time\":\"" + at + "\"},\"gemini-weekly\":{\"remaining_fraction\":0.3,\"reset_time\":\"" + at + "\"}}}";
            var info = new ProcessStartInfo(args[0]);
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardInput = true;
            info.RedirectStandardOutput = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            using (var host = Process.Start(info)) {
                Console.Error.WriteLine("fixture started callback");
                host.StandardInput.Write(data);
                host.StandardInput.Close();
                if (!host.WaitForExit(8000)) { host.Kill(); throw new Exception("callback timed out"); }
                Console.Error.WriteLine("fixture callback exited");
                if (!host.StandardOutput.ReadToEnd().EndsWith("\u2800")) throw new Exception("missing owner marker");
            }
            Console.Error.WriteLine("fixture awaiting scheduled lookup");
            DateTime deadline = DateTime.UtcNow.AddSeconds(20);
            while (DateTime.UtcNow < deadline) {
                if (File.Exists(cache + ".renewed")) {
                    string line = File.ReadAllText(cache + ".renewed");
                    if (line.Contains("91%") && line.Contains("83%") && line.Contains("72%") &&
                        File.Exists(requests) && File.ReadAllLines(requests).Length == 1) return 0;
                }
                Thread.Sleep(200);
            }
            throw new Exception("idle refresh failed; callback cache=" + File.Exists(cache) +
                ", usage called=" + File.Exists(requests) + ", renewal=" + File.Exists(cache + ".renewed"));
        }
    }
}
