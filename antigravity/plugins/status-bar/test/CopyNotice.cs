// Exercises the copy-notice logic inside the release StatusHost without a
// console: message parsing, label sizing and composer anchor detection.
using System;
using System.Reflection;

class CopyNotice {
    const BindingFlags Private = BindingFlags.NonPublic | BindingFlags.Static;
    static Type host;
    static object Call(string name, params object[] args) {
        return host.GetMethod(name, Private).Invoke(null, args);
    }
    static void Check(bool ok, string what) {
        if (!ok) throw new Exception("copy notice: " + what);
    }
    static int Main(string[] args) {
        host = Assembly.LoadFile(args[0]).GetType("StatusHost");
        Check((int)Call("CopyCount", "Copied 3 characters") == 3, "characters");
        Check((int)Call("CopyCount", "Copied 1 character") == 1, "singular character");
        Check((int)Call("CopyCount", "Copied 3 lines (42 characters)") == 42, "line count");
        Check((int)Call("CopyCount", "Copied 1 lines (1 character)") == 1, "singular line count");
        Check((int)Call("CopyCount", "Copied 12 characters   ") == 12, "trailing padding");
        Check((int)Call("CopyCount", "copied 3 characters") == -1, "lowercase ignored");
        Check((int)Call("CopyCount", "Copied 3 lines") == -1, "lines without characters ignored");
        Check((int)Call("CopyCount", "> Copied 3 characters") == -1, "prompt prefix ignored");
        Check((string)Call("CopyLabel", 3, 120) == "copied 3 chars to clipboard · turn off auto-copy in /config", "wide label");
        Check((string)Call("CopyLabel", 1, 120) == "copied 1 char to clipboard · turn off auto-copy in /config", "singular label");
        Check((string)Call("CopyLabel", 3, 29) == "copied 3 chars", "narrow label");
        Check((string)Call("CopyLabel", 3, 45) == "copied 3 chars to clipboard", "medium label");
        int width = 100, height = 40;
        var screen = new char[height, width];
        for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) screen[y, x] = ' ';
        for (int x = 0; x < width; x++) { screen[38, x] = '─'; screen[36, x] = '─'; }
        screen[37, 0] = '>';
        Check((int)Call("CopyAnchor", screen, height, width) == 35, "composer anchor");
        screen[36, 10] = 'X';
        Check((int)Call("CopyAnchor", screen, height, width) == -1, "text in border is not a divider");
        for (int x = 0; x < width; x++) screen[36, x] = ' ';
        for (int x = 0; x < width - 10; x++) screen[36, x] = '─';
        Check((int)Call("CopyAnchor", screen, height, width) == -1, "short divider ignored");
        return 0;
    }
}
