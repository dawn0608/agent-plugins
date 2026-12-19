// Runs under the host application's name (agy.exe) so StatusHost discovers this
// process as the session owner. Verifies that once a line has rendered, a hung
// or failing renderer returns that cached line and exits 0 well inside agy's
// 5-second statusline deadline.
using System;
using System.Diagnostics;
using System.IO;
using System.Text;

class StatusHostFallback {
    static int Main(string[] args) {
        try { return Run(args); }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
    static int Run(string[] args) {
        string host = args[0];
        string script = Path.Combine(Path.GetDirectoryName(host), "statusline.mjs");
        string payload = "{\"terminal_width\":100,\"cycle_mode\":\"plan\",\"model\":{\"display_name\":\"Gemini (High)\",\"id\":\"Gemini\",\"effort\":\"high\"},\"context_window\":{\"context_window_size\":100,\"used_percentage\":72},\"quota\":{\"gemini-5h\":{\"remaining_fraction\":0.81,\"reset_time\":\"2099-01-01T00:00:00Z\"},\"gemini-weekly\":{\"remaining_fraction\":0.92,\"reset_time\":\"2099-01-01T00:00:00Z\"}}}";
        var first = Callback(host, payload);
        if (first.Code != 0) throw new Exception("first callback exit " + first.Code + ": " + first.Err);
        if (!first.Out.EndsWith("⠀")) throw new Exception("missing owner marker");
        string line = first.Out;
        var emptyStdin = Callback(host, "   ");
        if (emptyStdin.Code != 0) throw new Exception("empty stdin exit " + emptyStdin.Code + ": " + emptyStdin.Err);
        if (emptyStdin.Out != line) throw new Exception("empty stdin fallback mismatch: [" + emptyStdin.Out + "] vs [" + line + "]");
        File.WriteAllText(script, "setTimeout(() => {}, 30000);\n");
        var hung = Callback(host, payload);
        if (hung.Code != 0) throw new Exception("hung renderer exit " + hung.Code + ": " + hung.Err);
        if (hung.Out != line) throw new Exception("hung fallback mismatch: [" + hung.Out + "] vs [" + line + "]");
        if (hung.Ms < 1000 || hung.Ms > 4500) throw new Exception("hung callback took " + hung.Ms + "ms");
        File.WriteAllText(script, "process.exit(1);\n");
        var failed = Callback(host, payload);
        if (failed.Code != 0) throw new Exception("failed renderer exit " + failed.Code + ": " + failed.Err);
        if (failed.Out != line) throw new Exception("fail fallback mismatch: [" + failed.Out + "]");
        Console.Error.WriteLine("PASS: Windows cached-line fallback (hung " + hung.Ms + "ms, failing " + failed.Ms + "ms)");
        return 0;
    }
    class Result { public int Code; public long Ms; public string Out = ""; public string Err = ""; }
    static Result Callback(string host, string payload) {
        var result = new Result();
        var watch = Stopwatch.StartNew();
        var info = new ProcessStartInfo(host);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        info.StandardOutputEncoding = Encoding.UTF8;
        info.StandardErrorEncoding = Encoding.UTF8;
        using (var hostProcess = Process.Start(info)) {
            hostProcess.StandardInput.Write(payload);
            hostProcess.StandardInput.Close();
            var output = hostProcess.StandardOutput.ReadToEndAsync();
            var error = hostProcess.StandardError.ReadToEndAsync();
            if (!hostProcess.WaitForExit(8000)) {
                try { hostProcess.Kill(); } catch (Exception) {}
                throw new Exception("callback timed out");
            }
            hostProcess.WaitForExit();
            if (output.Wait(1000)) result.Out = output.Result;
            if (error.Wait(1000)) result.Err = error.Result;
            result.Code = hostProcess.ExitCode;
        }
        watch.Stop();
        result.Ms = watch.ElapsedMilliseconds;
        return result;
    }
}
