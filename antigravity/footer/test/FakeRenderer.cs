// Stand-in statusline renderer for the Windows timeout fallback test.
// Built twice: /define:HANG sleeps past the callback deadline; otherwise it
// fails immediately.
using System.Threading;

class FakeRenderer {
    static int Main() {
#if HANG
        Thread.Sleep(30000);
#endif
        return 1;
    }
}
