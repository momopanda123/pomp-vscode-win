using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>The files of a drag: the file list of Windows programs, or the resources of a drag from VS Code's Explorer, tabs and lists.</summary>
internal static class DraggedFiles
{
    private const short FileDrop = 15; // CF_HDROP
    private static readonly short ChromiumData = unchecked((short)ClipboardFiles.RegisterClipboardFormatW("Chromium Web Custom MIME Data Format"));

    public static IReadOnlyList<string> Read(IDataObject data)
    {
        if (Read(data, FileDrop, ClipboardFiles.DropList) is { Length: > 0 } files) return files;
        return Read(data, ChromiumData, ClipboardFiles.Bytes) is { } custom ? Resources(custom) : [];
    }

    private static T? Read<T>(IDataObject data, short format, Func<nint, T> read) where T : class
    {
        var request = new FORMATETC { cfFormat = format, dwAspect = DVASPECT.DVASPECT_CONTENT, lindex = -1, tymed = TYMED.TYMED_HGLOBAL };
        if (data.QueryGetData(ref request) != 0) return null;
        STGMEDIUM medium;
        // Chromium says yes to every format it can name, whether or not this drag has it.
        try { data.GetData(ref request, out medium); }
        catch (COMException) { return null; }
        try { return read(medium.unionmember); }
        finally { ReleaseStgMedium(ref medium); }
    }

    /// <summary>Chromium's pickle: its size, the number of entries, then each type and value as a length and UTF-16 text padded to 4 bytes.</summary>
    internal static IReadOnlyList<string> Resources(ReadOnlySpan<byte> pickle)
    {
        if (pickle.Length < 8) return [];
        var rest = pickle[4..];
        var count = BinaryPrimitives.ReadUInt32LittleEndian(rest);
        rest = rest[4..];
        for (; count > 0; count--)
        {
            if (!Text(ref rest, out var type) || !Text(ref rest, out var value)) return [];
            if (type == "application/vnd.code.uri-list") return [.. value.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Select(FilePath).OfType<string>()];
        }
        return [];
    }

    private static bool Text(ref ReadOnlySpan<byte> rest, out string text)
    {
        text = "";
        if (rest.Length < 4) return false;
        var bytes = BinaryPrimitives.ReadUInt32LittleEndian(rest) * 2L;
        if (bytes > rest.Length - 4) return false;
        text = Encoding.Unicode.GetString(rest.Slice(4, (int)bytes));
        rest = rest[(int)Math.Min(rest.Length, 4 + (bytes + 3 & ~3L))..];
        return true;
    }

    private static string? FilePath(string resource)
    {
        if (!resource.StartsWith("file://", StringComparison.OrdinalIgnoreCase)) return null;
        var path = Uri.UnescapeDataString(resource[7..]).Replace('/', '\\');
        return path is ['\\', _, ':', ..] ? path[1..] : path.StartsWith('\\') ? null : @"\\" + path;
    }

    [DllImport("ole32.dll")] private static extern void ReleaseStgMedium(ref STGMEDIUM medium);
}
