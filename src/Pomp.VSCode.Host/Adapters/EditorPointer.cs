using System.Runtime.InteropServices;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>How far the mouse is to the right of VS Code's text caret on the caret's line. The editor API has no pixel positions.</summary>
internal static class EditorPointer
{
    /// <summary><c>offset</c> in physical pixels, <c>scale</c> of the window's display; null when the mouse is not on the caret's line.</summary>
    public static async Task<object?> ReadAsync(int processId, CancellationToken token)
    {
        if (!OperatingSystem.IsWindows()) return null;
        if (!GetCursorPos(out var pointer)) return null;
        // The click has just moved the caret; VS Code reports its new place a moment later.
        for (var attempt = 0; attempt < 10; attempt++)
        {
            var window = GetForegroundWindow();
            GetWindowThreadProcessId(window, out var owner);
            if (owner != processId) return null;
            if (Caret(window) is var (left, top, height) && pointer.Y >= top && pointer.Y < top + height && pointer.X >= left)
                return new { offset = pointer.X - left, scale = GetDpiForWindow(window) / 96.0 };
            await Task.Delay(25, token);
        }
        return null;
    }

    private static (int Left, int Top, int Height)? Caret(nint window)
    {
        if (!OperatingSystem.IsWindows()) return null;
        var id = typeof(IAccessible).GUID;
        if (AccessibleObjectFromWindow(window, 0xFFFFFFF8 /* OBJID_CARET */, ref id, out var found) != 0 || found is not IAccessible caret) return null;
        try { return caret.accLocation(out var left, out var top, out var width, out var height, 0) == 0 && height > 0 ? (left, top, height) : null; }
        finally { Marshal.ReleaseComObject(caret); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }

    /// <summary>oleacc IAccessible up to accLocation; the earlier members only hold their place in the table.</summary>
    [ComImport, Guid("618736E0-3C3D-11CF-810C-00AA00389B71"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface IAccessible
    {
        void accParent(); void accChildCount(); void accChild(); void accName(); void accValue(); void accDescription(); void accRole(); void accState();
        void accHelp(); void accHelpTopic(); void accKeyboardShortcut(); void accFocus(); void accSelection(); void accDefaultAction(); void accSelect();
        [PreserveSig] int accLocation(out int left, out int top, out int width, out int height, [MarshalAs(UnmanagedType.Struct)] object child);
    }

    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int processId);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(nint window);
    [DllImport("oleacc.dll")] private static extern int AccessibleObjectFromWindow(nint window, uint objectId, ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object? found);
}
