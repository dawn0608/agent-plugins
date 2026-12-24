// The fixture runs under the host application's process name so the real status
// callback discovers it and scopes its cache/timer exactly as in a live session.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;

class WindowsSession {
    static string ReadTextSafe(string path) {
        try {
            if (!File.Exists(path)) return "";
            using (var st = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var r = new StreamReader(st, Encoding.UTF8)) return r.ReadToEnd();
        } catch (IOException) {
            return "";
        } catch (UnauthorizedAccessException) {
            return "";
        }
    }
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
            string transcript = Path.Combine(here, "transcript.jsonl");
            File.WriteAllText(transcript,
                "{\"step_index\":0,\"type\":\"USER_INPUT\",\"status\":\"DONE\",\"content\":\"hi\"}\n" +
                "{\"step_index\":1,\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"input_tokens\":15000,\"cache_read_tokens\":0}\n" +
                "{\"step_index\":10,\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"input_tokens\":4000,\"cache_read_tokens\":460000}\n",
                Encoding.UTF8);
            string at = DateTime.UtcNow.AddSeconds(4).ToString("yyyy-MM-ddTHH:mm:ssZ");
            string escapedTranscript = transcript.Replace("\\", "\\\\");
            string data = "{\"terminal_width\":100,\"model\":{\"id\":\"Gemini\"},\"transcript_path\":\"" + escapedTranscript + "\",\"context_window\":{\"context_window_size\":1048576,\"used_percentage\":88,\"current_usage\":{\"input_tokens\":4000,\"cache_read_input_tokens\":460000}},\"quota\":{\"gemini-5h\":{\"remaining_fraction\":0.2,\"reset_time\":\"" + at + "\"},\"gemini-weekly\":{\"remaining_fraction\":0.3,\"reset_time\":\"" + at + "\"}}}";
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
            bool renewedOk = false;
            while (DateTime.UtcNow < deadline) {
                string line = ReadTextSafe(cache + ".renewed");
                if (line.Length > 0 && line.Contains("91%") && line.Contains("83%") && line.Contains("88%") &&
                    File.Exists(requests) && File.ReadAllLines(requests).Length == 1) {
                    renewedOk = true;
                    break;
                }
                Thread.Sleep(200);
            }
            if (!renewedOk) {
                throw new Exception("idle refresh failed; callback cache=" + File.Exists(cache) +
                    ", usage called=" + File.Exists(requests) + ", renewal=" + File.Exists(cache + ".renewed"));
            }
            // Verify subsequent callbacks reuse the warm watcher pipe and render fresh state cleanly.
            string warmData = "{\"terminal_width\":100,\"cycle_mode\":\"accept-edits\",\"cwd\":\"C:\\\\warm-pipe\",\"model\":{\"id\":\"Gemini\"},\"transcript_path\":\"" + escapedTranscript + "\",\"context_window\":{\"context_window_size\":1048576,\"used_percentage\":88,\"current_usage\":{\"input_tokens\":4000,\"cache_read_input_tokens\":460000}},\"quota\":{\"gemini-5h\":{\"remaining_fraction\":0.91,\"reset_time\":\"2099-01-01T00:00:00Z\"},\"gemini-weekly\":{\"remaining_fraction\":0.83,\"reset_time\":\"2099-01-01T00:00:00Z\"}}}";
            using (var warmHost = Process.Start(info)) {
                warmHost.StandardInput.Write(warmData);
                warmHost.StandardInput.Close();
                if (!warmHost.WaitForExit(8000)) { warmHost.Kill(); throw new Exception("warm callback timed out"); }
                string warmOut = warmHost.StandardOutput.ReadToEnd();
                if (warmHost.ExitCode != 0 || !warmOut.EndsWith("\u2800") || !warmOut.Contains("warm-pipe") || !warmOut.Contains("accept-edits")) {
                    throw new Exception("warm callback failed: exit=" + warmHost.ExitCode + " out=" + warmOut);
                }
            }
            // Verify local transcript watch picks up /compact CHECKPOINT without any extra usage call.
            File.AppendAllText(transcript,
                "{\"step_index\":11,\"type\":\"CHECKPOINT\",\"status\":\"DONE\",\"input_tokens\":464000,\"cache_read_tokens\":0,\"output_tokens\":6000,\"content\":\"summary\"}\n",
                Encoding.UTF8);
            DateTime compactDeadline = DateTime.UtcNow.AddSeconds(10);
            while (DateTime.UtcNow < compactDeadline) {
                string line = ReadTextSafe(cache + ".renewed");
                if (line.Length > 0 && line.Contains("91%") && line.Contains("83%") && line.Contains("4%") && !line.Contains("88%") &&
                    File.ReadAllLines(requests).Length == 1) return 0;
                Thread.Sleep(200);
            }
            throw new Exception("local compact watch failed; renewed=" + ReadTextSafe(cache + ".renewed") +
                ", calls=" + File.ReadAllLines(requests).Length);
        }
    }
}
