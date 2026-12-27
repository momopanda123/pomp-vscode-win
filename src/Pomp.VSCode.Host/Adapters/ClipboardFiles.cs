using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using Pomp.Hosting;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>What a paste of files or an image into the chat takes from the Windows clipboard. VS Code's own clipboard API reads text only.</summary>
internal static class ClipboardFiles
{
    private const uint Bitmap = 2, FileDrop = 15; // CF_BITMAP (Windows also makes it from CF_DIB and CF_DIBV5), CF_HDROP

    /// <summary>The copied files, else the image as PNG: as the source program encoded it (transparency kept), or its bitmap.</summary>
    public static async Task<(IReadOnlyList<string> Paths, byte[]? Png)> ReadAsync(CancellationToken token)
    {
        // Another program may have the clipboard open for a moment.
        for (var attempt = 0; !OpenClipboard(0); attempt++)
        {
            if (attempt == 10) throw new IOException(PompLanguage.Pick("클립보드를 읽지 못했어요. 다시 시도하세요.", "Could not read the clipboard. Try again."));
            await Task.Delay(50, token);
        }
        try
        {
            if (GetClipboardData(FileDrop) is var drop and not 0) return (DropList(drop), null);
            if (GetClipboardData(RegisterClipboardFormatW("PNG")) is var png and not 0) return ([], Bytes(png));
            return ([], GetClipboardData(Bitmap) is var bitmap and not 0 ? Encode(bitmap) : null);
        }
        finally { CloseClipboard(); }
    }

    internal static string[] DropList(nint drop)
    {
        var paths = new string[DragQueryFileW(drop, uint.MaxValue, null, 0)];
        for (uint i = 0; i < paths.Length; i++)
        {
            var path = new StringBuilder((int)DragQueryFileW(drop, i, null, 0) + 1);
            DragQueryFileW(drop, i, path, (uint)path.Capacity);
            paths[i] = path.ToString();
        }
        return paths;
    }

    internal static byte[] Bytes(nint memory)
    {
        var address = GlobalLock(memory);
        if (address == 0) return [];
        try
        {
            var bytes = new byte[checked((int)GlobalSize(memory))];
            Marshal.Copy(address, bytes, 0, bytes.Length);
            return bytes;
        }
        finally { GlobalUnlock(memory); }
    }

    private static byte[] Encode(nint bitmap)
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(6, 1)) throw new PlatformNotSupportedException();
        using var image = Image.FromHbitmap(bitmap);
        using var png = new MemoryStream();
        image.Save(png, ImageFormat.Png);
        return png.ToArray();
    }

    [DllImport("user32.dll")] private static extern bool OpenClipboard(nint owner);
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern nint GetClipboardData(uint format);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] internal static extern uint RegisterClipboardFormatW(string name);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern uint DragQueryFileW(nint drop, uint index, StringBuilder? path, uint length);
    [DllImport("kernel32.dll")] private static extern nint GlobalLock(nint handle);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(nint handle);
    [DllImport("kernel32.dll")] private static extern nuint GlobalSize(nint handle);
}
