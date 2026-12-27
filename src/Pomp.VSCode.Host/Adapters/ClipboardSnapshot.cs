using System.Runtime.InteropServices;
using Pomp.Hosting;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>
/// The whole clipboard, put back after VS Code's "Copy Path" has told the extension which Explorer items are selected (there is no API for it).
/// GDI handles are left out: Windows makes them again from the bitmap bytes that stand beside them.
/// </summary>
internal sealed class ClipboardSnapshot
{
    private const int MaxBytes = 256 * 1024 * 1024;
    private readonly List<(uint Format, byte[] Data)> _formats = [];

    public static ClipboardSnapshot Take()
    {
        var snapshot = new ClipboardSnapshot();
        Use(0, () =>
        {
            long total = 0;
            for (uint format = 0; (format = EnumClipboardFormats(format)) != 0;)
            {
                if (format is 2 or 3 or 9 or 14 or >= 0x80 and <= 0x8E or >= 0x300 and <= 0x3FF) continue;
                var memory = GetClipboardData(format);
                var size = memory == 0 ? 0 : (long)GlobalSize(memory);
                if (size == 0 || (total += size) > MaxBytes || GlobalLock(memory) is var address && address == 0) continue;
                try
                {
                    var data = new byte[size];
                    Marshal.Copy(address, data, 0, data.Length);
                    snapshot._formats.Add((format, data));
                }
                finally { GlobalUnlock(memory); }
            }
        });
        return snapshot;
    }

    public void Restore()
    {
        var owner = CreateWindowExW(0, "STATIC", "POMP", 0, 0, 0, 0, 0, -3, 0, 0, 0);
        if (owner == 0) throw new IOException("Could not create the clipboard owner.");
        try
        {
            Use(owner, () =>
            {
                EmptyClipboard();
                foreach (var (format, data) in _formats)
                {
                    var memory = GlobalAlloc(2 /* GMEM_MOVEABLE */, (nuint)data.Length);
                    if (memory == 0) throw new OutOfMemoryException();
                    Marshal.Copy(data, 0, GlobalLock(memory), data.Length);
                    GlobalUnlock(memory);
                    if (SetClipboardData(format, memory) == 0) GlobalFree(memory);
                }
            });
        }
        finally { DestroyWindow(owner); }
    }

    private static void Use(nint owner, Action action)
    {
        for (var attempt = 0; !OpenClipboard(owner); attempt++)
        {
            if (attempt == 10) throw new IOException(PompLanguage.Pick("클립보드를 사용할 수 없어요. 다시 시도하세요.", "The clipboard is busy. Try again."));
            Thread.Sleep(20);
        }
        try { action(); }
        finally { CloseClipboard(); }
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern nint CreateWindowExW(uint ex, string cls, string name, uint style, int x, int y, int w, int h, nint parent, nint menu, nint instance, nint param);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(nint window);
    [DllImport("user32.dll")] private static extern bool OpenClipboard(nint owner);
    [DllImport("user32.dll")] private static extern bool EmptyClipboard();
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern uint EnumClipboardFormats(uint format);
    [DllImport("user32.dll")] private static extern nint GetClipboardData(uint format);
    [DllImport("user32.dll")] private static extern nint SetClipboardData(uint format, nint memory);
    [DllImport("kernel32.dll")] private static extern nint GlobalAlloc(uint flags, nuint count);
    [DllImport("kernel32.dll")] private static extern nuint GlobalSize(nint handle);
    [DllImport("kernel32.dll")] private static extern nint GlobalLock(nint handle);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(nint handle);
    [DllImport("kernel32.dll")] private static extern nint GlobalFree(nint handle);
}
