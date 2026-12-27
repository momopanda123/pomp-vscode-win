using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>Distances of the chat page from the edges of its VS Code window, in device-independent pixels; null when not known.</summary>
internal sealed record ChatInsets(double? Left, double? Top, double? Right, double? Bottom);

/// <summary>
/// Takes files dragged onto the chat. VS Code keeps drags away from a web view unless Shift is held, and Chromium never gives it one
/// that began in VS Code itself. Windows reports each drag, and while one lasts an invisible window lies over the chat page as its drop
/// target. It gets the files' own paths. Any other drag passes through to VS Code.
/// </summary>
internal sealed class ChatDropTarget : IDisposable, ChatDropTarget.IDropTarget
{
    private const uint CaptureStart = 8, CaptureEnd = 9, WmTimer = 0x0113, WmQuit = 0x0012, CopyEffect = 1, LinkEffect = 4;
    private const int FollowMs = 10, EndedTicks = 50;

    /// <summary><c>Width</c> and <c>Height</c> in the page's pixels, <c>Scale</c> physical pixels to each of them.</summary>
    private sealed record Area(nint Window, ChatInsets Insets, double Width, double Height, double Scale);
    internal readonly record struct Bounds(int Left, int Top, int Right, int Bottom)
    {
        public bool Contains(Point at) => at.X >= Left && at.X < Right && at.Y >= Top && at.Y < Bottom;
    }

    private readonly Action<IReadOnlyList<string>, double, double> _dropped;
    private readonly WinEventProc _onCapture;
    private readonly object _gate = new();
    private volatile Area? _area;
    private Thread? _thread;
    private uint _threadId;
    private bool _disposed;
    // Only the drop thread uses these.
    private nint _overlay, _timer;
    private Bounds _bounds;
    private double _scale;
    private bool _shown, _refused;
    private int _idle;
    private IReadOnlyList<string> _paths = [];

    /// <param name="dropped">The files, and where in the page they were dropped, in its own pixels.</param>
    public ChatDropTarget(Action<IReadOnlyList<string>, double, double> dropped) { _dropped = dropped; _onCapture = OnCapture; }

    public void Hide() => _area = null;

    /// <summary>
    /// Where the page is. <paramref name="pointer"/> (a mouse position relative to the window and to the page) places it exactly; without
    /// one it stays at <paramref name="known"/>. Returns the distances to pass the next time, or null while the window is not known.
    /// </summary>
    public ChatInsets? Place(int processId, double width, double height, double scale, (double WindowX, double WindowY, double PageX, double PageY)? pointer, ChatInsets known)
    {
        if (!OperatingSystem.IsWindows()) return null;
        var old = SetThreadDpiAwarenessContext(-4);
        try
        {
            var window = pointer != null && GetCursorPos(out var at) ? Owned(GetAncestor(WindowFromPoint(at), 2), processId) : 0;
            if (window == 0) window = _area is { } last && IsWindow(last.Window) ? last.Window : Owned(GetForegroundWindow(), processId);
            if (window == 0 || !GetWindowRect(window, out var frame)) { Hide(); return null; }
            if (pointer is { } p)
            {
                var dip = GetDpiForWindow(window) / 96.0;
                double left = p.WindowX - p.PageX * scale / dip, top = p.WindowY - p.PageY * scale / dip;
                known = new(left, top, (frame.Right - frame.Left) / dip - left - width * scale / dip, null);
            }
            _area = new(window, known, width, height, scale);
            Start();
            return known;
        }
        finally { SetThreadDpiAwarenessContext(old); }
    }

    /// <summary>The page keeps its distance from the side of the window it is nearer to when the window or the side bar changes its size.</summary>
    internal static Bounds Locate(Bounds window, double dip, ChatInsets insets, double width, double height)
    {
        var left = insets.Right is { } right && !(insets.Left <= right) ? window.Right - right * dip - width : window.Left + (insets.Left ?? 0) * dip;
        var top = insets.Top is { } fromTop ? window.Top + fromTop * dip : window.Bottom - (insets.Bottom ?? 0) * dip - height;
        return new((int)Math.Round(left), (int)Math.Round(top), (int)Math.Round(left + width), (int)Math.Round(top + height));
    }

    private static nint Owned(nint window, int processId) => GetWindowThreadProcessId(window, out var owner) != 0 && owner == processId ? window : 0;

    private void Start()
    {
        if (!OperatingSystem.IsWindows()) return;
        lock (_gate)
        {
            if (_thread != null || _disposed) return;
            _thread = new Thread(Run) { IsBackground = true, Name = "Chat drops" };
            _thread.SetApartmentState(ApartmentState.STA);
            _thread.Start();
        }
    }

    private void Run()
    {
        SetThreadDpiAwarenessContext(-4);
        if (OleInitialize(0) < 0) return;
        nint hook = 0;
        try
        {
            // Topmost, no taskbar button, never active. Windows hits a layered window with an opacity of 1 in 255.
            _overlay = CreateWindowExW(0x08080088, "Static", null, 0x80000100 /* WS_POPUP | SS_NOTIFY */, 0, 0, 0, 0, 0, 0, 0, 0);
            if (_overlay == 0) throw new Win32Exception();
            SetLayeredWindowAttributes(_overlay, 0, 1, 2);
            Marshal.ThrowExceptionForHR(RegisterDragDrop(_overlay, this));
            hook = SetWinEventHook(CaptureStart, CaptureEnd, 0, _onCapture, 0, 0, 0);
            lock (_gate)
            {
                if (_disposed) return;
                _threadId = GetCurrentThreadId();
            }
            while (GetMessageW(out var message, 0, 0, 0) > 0)
                if (message.Id == WmTimer && message.Window == _overlay) Follow();
                else DispatchMessageW(ref message);
        }
        finally
        {
            if (hook != 0) UnhookWinEvent(hook);
            if (_overlay != 0) { RevokeDragDrop(_overlay); DestroyWindow(_overlay); }
            OleUninitialize();
        }
    }

    /// <summary>OLE takes the mouse with a window of its own for as long as a drag lasts, in whichever program it began.</summary>
    private void OnCapture(nint hook, uint kind, nint window, int item, int child, uint thread, uint time)
    {
        var name = new StringBuilder(32);
        if (GetClassNameW(window, name, name.Capacity) == 0 || name.ToString() != "CLIPBRDWNDCLASS") return;
        End();
        if (kind == CaptureStart && _area != null) _timer = SetTimer(_overlay, 1, FollowMs, 0);
    }

    private void Follow()
    {
        // The end can go unnoticed when the program that began the drag goes away.
        if (GetAsyncKeyState(1) >= 0 && GetAsyncKeyState(2) >= 0) { if (++_idle > EndedTicks) End(); return; }
        _idle = 0;
        if (_refused || !GetCursorPos(out var at)) return;
        if (_area is not { } area || !GetWindowRect(area.Window, out var frame)) { Cover(false); return; }
        var bounds = Locate(frame, GetDpiForWindow(area.Window) / 96.0, area.Insets, area.Width * area.Scale, area.Height * area.Scale);
        if (!bounds.Contains(at)) { Cover(false); return; }
        // Another window may lie over the chat.
        if (_shown || GetAncestor(WindowFromPoint(at), 2) != area.Window) return;
        (_bounds, _scale) = (bounds, area.Scale);
        Cover(true);
    }

    private void Cover(bool show)
    {
        if (_shown == show) return;
        _shown = show;
        if (show) SetWindowPos(_overlay, -1, _bounds.Left, _bounds.Top, _bounds.Right - _bounds.Left, _bounds.Bottom - _bounds.Top, 0x0250 /* no activation, show, no owner order */);
        else ShowWindow(_overlay, 0);
    }

    private void End()
    {
        if (_timer != 0) KillTimer(_overlay, 1);
        _timer = 0;
        _idle = 0;
        _refused = false;
        Cover(false);
    }

    int IDropTarget.DragEnter(IDataObject data, uint keys, long point, ref uint effect)
    {
        try { _paths = DraggedFiles.Read(data); }
        catch (Exception ex) when (ex is COMException or ExternalException or ArgumentException or OutOfMemoryException) { _paths = []; }
        if (_paths.Count == 0) { _refused = true; Cover(false); }
        return Accept(ref effect);
    }
    int IDropTarget.DragOver(uint keys, long point, ref uint effect) => Accept(ref effect);
    int IDropTarget.DragLeave() { _paths = []; return 0; }
    int IDropTarget.Drop(IDataObject data, uint keys, long point, ref uint effect)
    {
        var paths = _paths;
        _paths = [];
        if (paths.Count > 0) _dropped(paths, ((int)point - _bounds.Left) / _scale, ((int)(point >> 32) - _bounds.Top) / _scale);
        effect = paths.Count == 0 ? 0 : Effect(effect);
        return 0;
    }
    private int Accept(ref uint effect) { effect = _paths.Count == 0 ? 0 : Effect(effect); return 0; }
    /// <summary>Never a move: the source would delete its files.</summary>
    private static uint Effect(uint allowed) => (allowed & CopyEffect) != 0 ? CopyEffect : allowed & LinkEffect;

    public void Dispose()
    {
        lock (_gate)
        {
            _disposed = true;
            if (_threadId != 0) PostThreadMessageW(_threadId, WmQuit, 0, 0);
        }
    }

    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Message { public nint Window; public uint Id; public nint W, L; public uint Time; public Point At; public uint Reserved; }
    private delegate void WinEventProc(nint hook, uint kind, nint window, int item, int child, uint thread, uint time);

    [ComImport, Guid("00000122-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IDropTarget
    {
        [PreserveSig] int DragEnter(IDataObject data, uint keys, long point, ref uint effect);
        [PreserveSig] int DragOver(uint keys, long point, ref uint effect);
        [PreserveSig] int DragLeave();
        [PreserveSig] int Drop(IDataObject data, uint keys, long point, ref uint effect);
    }

    [DllImport("ole32.dll")] private static extern int OleInitialize(nint reserved);
    [DllImport("ole32.dll")] private static extern void OleUninitialize();
    [DllImport("ole32.dll")] private static extern int RegisterDragDrop(nint window, IDropTarget target);
    [DllImport("ole32.dll")] private static extern int RevokeDragDrop(nint window);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] private static extern nint SetThreadDpiAwarenessContext(nint context);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(nint window);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern nint GetAncestor(nint window, uint kind);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int processId);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(nint window, out Bounds bounds);
    [DllImport("user32.dll")] private static extern bool IsWindow(nint window);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern int GetClassNameW(nint window, StringBuilder name, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern nint CreateWindowExW(uint extended, string type, string? title, uint style, int x, int y, int width, int height, nint parent, nint menu, nint module, nint data);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(nint window);
    [DllImport("user32.dll")] private static extern bool ShowWindow(nint window, int command);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(nint window, nint after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool SetLayeredWindowAttributes(nint window, uint color, byte alpha, uint flags);
    [DllImport("user32.dll")] private static extern nint SetWinEventHook(uint first, uint last, nint module, WinEventProc callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(nint hook);
    [DllImport("user32.dll")] private static extern nint SetTimer(nint window, nint id, uint ms, nint callback);
    [DllImport("user32.dll")] private static extern bool KillTimer(nint window, nint id);
    [DllImport("user32.dll", ExactSpelling = true)] private static extern int GetMessageW(out Message message, nint window, uint first, uint last);
    [DllImport("user32.dll", ExactSpelling = true)] private static extern nint DispatchMessageW(ref Message message);
    [DllImport("user32.dll", ExactSpelling = true)] private static extern bool PostThreadMessageW(uint thread, uint message, nint w, nint l);
}
