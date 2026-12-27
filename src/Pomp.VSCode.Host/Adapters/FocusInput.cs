using System.Runtime.InteropServices;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>What the user holds while the chat loses the keyboard: tells a click or a Ctrl chord from a window VS Code activated itself.</summary>
internal static class FocusInput
{
    /// <summary><c>clicked</c>: a mouse button is held over a VS Code window; a click in another program is no choice of a pane.</summary>
    public static object Read(int processId) => new { clicked = MouseDown() && OverWindowOf(processId), ctrl = Down(0x11) };

    private static bool Down(int key) => GetAsyncKeyState(key) < 0;
    // VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2.
    private static bool MouseDown() => Down(1) || Down(2) || Down(4) || Down(5) || Down(6);
    private static bool OverWindowOf(int processId)
    {
        if (!GetCursorPos(out var point)) return false;
        GetWindowThreadProcessId(GetAncestor(WindowFromPoint(point), 2 /* GA_ROOT */), out var owner);
        return owner == processId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern nint GetAncestor(nint window, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int processId);
}
