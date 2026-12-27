using System.Globalization;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using Newtonsoft.Json;
using Pomp.Hosting;
using Pomp.Json;
using Pomp.Ui;

namespace Pomp.VSCode.Host.Adapters;

// VS Code exposes text only. Supply CF_HTML alongside the same visible text so both POMP clients can paste reference chips.
internal static class ReferenceClipboard
{
    public static void Copy(CodeReference reference)
    {
        var json = JsonConvert.SerializeObject(reference, new JsonSerializerSettings
        {
            ContractResolver = PompJson.Settings.ContractResolver, StringEscapeHandling = StringEscapeHandling.EscapeNonAscii,
        });
        Copy(reference.Text, $"data-pomp-code-ref=\"{Convert.ToBase64String(Encoding.UTF8.GetBytes(json))}\"");
    }

    public static void CopyPaths(string[] paths) => Copy(string.Join("\r\n", paths), "data-pomp-paths=\"1\"");

    internal static byte[] Html(string text, string attribute)
    {
        const string header = "Version:1.0\r\nStartHTML:{0:D10}\r\nEndHTML:{1:D10}\r\nStartFragment:{2:D10}\r\nEndFragment:{3:D10}\r\n";
        const string before = "<html><body><!--StartFragment-->", after = "<!--EndFragment--></body></html>";
        string fragment = $"<span {attribute} style=\"white-space: pre-wrap\">{WebUtility.HtmlEncode(text)}</span>";
        int offset = string.Format(CultureInfo.InvariantCulture, header, 0, 0, 0, 0).Length;
        int start = offset + before.Length, end = start + Encoding.UTF8.GetByteCount(fragment);
        return Encoding.UTF8.GetBytes(string.Format(CultureInfo.InvariantCulture, header, offset, end + after.Length, start, end) + before + fragment + after + '\0');
    }

    private static void Copy(string text, string attribute)
    {
        if (text.Contains('\0')) throw new ArgumentException("Clipboard text cannot contain NUL.");
        var html = Html(text, attribute);
        var unicode = Encoding.Unicode.GetBytes(text + '\0');
        uint format = RegisterClipboardFormatW("HTML Format");
        if (format == 0) throw new IOException("Could not register the clipboard format.");
        // EmptyClipboard must have a real owner. Keep the message-only window on this thread until both formats are committed.
        var window = CreateWindowExW(0, "STATIC", "POMP", 0, 0, 0, 0, 0, -3, 0, 0, 0);
        if (window == 0) throw new IOException("Could not create the clipboard owner.");
        try
        {
            if (!OpenClipboard(window)) throw new IOException(PompLanguage.Pick("클립보드에 복사하지 못했어요. 다시 시도하세요.", "could not write to the clipboard. Try again."));
            try
            {
                if (!EmptyClipboard()) throw new IOException("Could not update the clipboard.");
                Set(13, unicode); // CF_UNICODETEXT
                Set(format, html);
            }
            finally { CloseClipboard(); }
        }
        finally { DestroyWindow(window); }
    }

    private static void Set(uint format, byte[] bytes)
    {
        nint memory = GlobalAlloc(2, (nuint)bytes.Length); // GMEM_MOVEABLE, ownership transfers on success only.
        if (memory == 0) throw new OutOfMemoryException();
        try
        {
            var address = GlobalLock(memory);
            if (address == 0) throw new IOException("Could not lock clipboard data.");
            try { Marshal.Copy(bytes, 0, address, bytes.Length); }
            finally { GlobalUnlock(memory); }
            if (SetClipboardData(format, memory) == 0) throw new IOException("Could not set clipboard data.");
            memory = 0;
        }
        finally { if (memory != 0) GlobalFree(memory); }
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern uint RegisterClipboardFormatW(string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern nint CreateWindowExW(uint ex, string cls, string name, uint style, int x, int y, int w, int h, nint parent, nint menu, nint instance, nint param);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(nint window);
    [DllImport("user32.dll")] private static extern bool OpenClipboard(nint owner);
    [DllImport("user32.dll")] private static extern bool EmptyClipboard();
    [DllImport("user32.dll")] private static extern nint SetClipboardData(uint format, nint memory);
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("kernel32.dll")] private static extern nint GlobalAlloc(uint flags, nuint count);
    [DllImport("kernel32.dll")] private static extern nint GlobalLock(nint handle);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(nint handle);
    [DllImport("kernel32.dll")] private static extern nint GlobalFree(nint handle);
}
