using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using Pomp.Features;

namespace Pomp.VSCode.Host.Hosting;

/// <summary>Screen capture and input with the safeguards of the Visual Studio extension (VsHostEnvironment.Desktop.cs).</summary>
/// <remarks>The process is per-monitor DPI aware (Program.cs): monitor rectangles, the GDI source and the pointer all use physical pixels.</remarks>
internal static class WindowsDesktop
{
    private sealed class ScreenState
    {
        public readonly List<(nint Id, Rectangle Bounds, uint DpiX, uint DpiY)> Monitors = ReadMonitors();
        public readonly Rectangle Bounds;
        private readonly nint _window = GetForegroundWindow();
        private readonly nint _focus;
        private readonly uint _threadId, _processId;
        private readonly Rectangle _windowBounds;
        private readonly List<(nint Handle, Rectangle Bounds)> _windows = new();

        public ScreenState()
        {
            Bounds = Monitors[0].Bounds;
            foreach (var monitor in Monitors) Bounds = Rectangle.Union(Bounds, monitor.Bounds);
            _threadId = GetWindowThreadProcessId(_window, out _processId);
            if (_threadId == 0 || !GetWindowRect(_window, out var rect)) throw new InvalidOperationException("No active desktop window.");
            _windowBounds = rect.Bounds;
            _focus = FocusWithin(_window);
            // Save top-level bounds in Z order. Approval may cover the intended target or leave a dialog in front.
            if (!EnumWindows((handle, _) =>
            {
                if (Visible(handle) && GetWindowRect(handle, out var area) && area.Bounds.IntersectsWith(Bounds))
                    _windows.Add((handle, area.Bounds));
                return true;
            }, 0)) throw new InvalidOperationException("Cannot determine the desktop window layout.");
        }

        private static List<(nint Id, Rectangle Bounds, uint DpiX, uint DpiY)> ReadMonitors()
        {
            var monitors = new List<(nint, Rectangle, uint, uint)>();
            bool Add(nint monitor, nint dc, ref Rect rect, nint data)
            {
                if (GetDpiForMonitor(monitor, 0, out var x, out var y) != 0) return false;
                monitors.Add((monitor, rect.Bounds, x, y));
                return true;
            }
            // GetCursorPos requires this thread's desktop to be the current input desktop (not a lock or UAC screen).
            if (!GetCursorPos(out _) || !EnumDisplayMonitors(0, 0, Add, 0) || monitors.Count == 0)
                throw new InvalidOperationException("The interactive desktop is unavailable.");
            return monitors;
        }

        public void CheckLayout()
        {
            if (!Monitors.SequenceEqual(ReadMonitors()))
                throw new InvalidOperationException("Display layout or scaling changed. Capture the desktop again.");
        }

        private static bool Visible(nint handle) => IsWindowVisible(handle) && !IsIconic(handle) &&
            DwmGetWindowAttribute(handle, 14 /* DWMWA_CLOAKED */, out int cloaked, sizeof(int)) == 0 && cloaked == 0;

        private bool SameWindow() => GetWindowThreadProcessId(_window, out var pid) == _threadId && pid == _processId &&
            Visible(_window) && IsWindowEnabled(_window) && GetWindowRect(_window, out var rect) && rect.Bounds == _windowBounds;

        /// <param name="input">Null right after a capture.</param>
        /// <param name="editorProcessId">The process that owns the VS Code windows.</param>
        public void CheckForeground(DesktopInput? input, int editorProcessId, CancellationToken token)
        {
            bool keyboard = input?.Action is "key" or "type";
            var current = GetForegroundWindow();
            if (input?.RestoreFocus == true && current != _window && SameWindow() && (!keyboard || _focus != 0)
                && GetWindowThreadProcessId(current, out var pid) != 0 && pid == editorProcessId && _processId != pid)
            {
                // Only an explicit approval in this VS Code can return focus to the exact captured external window.
                // SetForegroundWindow can be asynchronous across input queues; let the target process activation first.
                CheckButtons();
                token.ThrowIfCancellationRequested();
                // Windows lets a background process move the foreground only after it has sent input itself; an empty mouse event does nothing else.
                if (GetForegroundWindow() != current || SendInput(1, [new InputEvent()], Marshal.SizeOf<InputEvent>()) != 1 || !SetForegroundWindow(_window) ||
                    SendMessageTimeoutW(_window, 0 /* WM_NULL */, 0, 0, 3 /* BLOCK | ABORTIFHUNG */, 250, out _) == 0)
                    throw new InvalidOperationException("Could not return to the captured window.");
                CheckLayout();
            }
            if (!SameWindow() || GetForegroundWindow() != _window)
                throw new InvalidOperationException("The foreground window changed. Capture the desktop again.");
            if ((keyboard && _focus == 0) || ((keyboard || input == null) && FocusWithin(_window) != _focus))
                throw new InvalidOperationException("Keyboard focus changed. Capture the desktop again.");
        }

        public void CheckTarget(Point point)
        {
            var target = _windows.FirstOrDefault(w => w.Bounds.Contains(point));
            if (target.Handle == 0 || GetAncestor(WindowFromPoint(point), 2 /* GA_ROOT */) != target.Handle ||
                !IsWindowEnabled(target.Handle) || !GetWindowRect(target.Handle, out var area) || area.Bounds != target.Bounds)
                throw new InvalidOperationException("The pointer target changed or is covered. Capture the desktop again.");
        }
    }

    public static DesktopSnapshot Capture(CancellationToken token)
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(6, 1)) throw new PlatformNotSupportedException();
        token.ThrowIfCancellationRequested();
        var state = new ScreenState();
        var bounds = state.Bounds;
        // Downsample in GDI, without allocating a full-resolution bitmap of every monitor.
        double scale = Math.Min(1, Math.Min(3200.0 / Math.Max(bounds.Width, bounds.Height),
            Math.Sqrt(4_000_000.0 / bounds.Width / bounds.Height)));
        int width = Math.Max(1, (int)(bounds.Width * scale)), height = Math.Max(1, (int)(bounds.Height * scale));
        using var image = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        using (var graphics = Graphics.FromImage(image))
        {
            var destination = graphics.GetHdc();
            try
            {
                var source = GetDC(0);
                if (source == 0) throw new InvalidOperationException("Cannot read the desktop.");
                try
                {
                    token.ThrowIfCancellationRequested();
                    if (SetStretchBltMode(destination, 4 /* HALFTONE */) == 0 || !SetBrushOrgEx(destination, 0, 0, 0) ||
                        !StretchBlt(destination, 0, 0, width, height, source, bounds.Left, bounds.Top, bounds.Width, bounds.Height,
                            0x40CC0020 /* SRCCOPY | CAPTUREBLT */))
                        throw new InvalidOperationException("Windows could not capture the desktop.");
                }
                finally { ReleaseDC(0, source); }
            }
            finally { graphics.ReleaseHdc(destination); }
        }
        state.CheckLayout();
        state.CheckForeground(null, 0, token);
        return Encode(image, state, token);
    }

    private static DesktopSnapshot Encode(Bitmap image, ScreenState state, CancellationToken token)
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(6, 1)) throw new PlatformNotSupportedException();
        token.ThrowIfCancellationRequested();
        using var stream = new MemoryStream();
        image.Save(stream, ImageFormat.Jpeg);
        token.ThrowIfCancellationRequested();
        if (stream.Length <= 2 * 1024 * 1024) return new DesktopSnapshot(stream.ToArray(), image.Width, image.Height, state);
        using var smaller = new Bitmap(image, Math.Max(1, image.Width / 2), Math.Max(1, image.Height / 2));
        return Encode(smaller, state, token);
    }

    public static void Input(DesktopSnapshot screen, DesktopInput input, int editorProcessId, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (screen.State is not ScreenState state) throw new InvalidOperationException("Capture the desktop before sending input.");
        state.CheckLayout();
        bool keyboard = input.Action is "type" or "key";
        var point = default(Point);
        var events = input.Action switch
        {
            "type" => UnicodeText(input.Text!),
            "key" => Chord(input.Text!),
            _ => Pointer(state, screen, input, out point),
        };
        state.CheckForeground(input, editorProcessId, token);
        if (!keyboard)
        {
            if (!GetClipCursor(out var clip) || !clip.Bounds.Contains(point))
                throw new InvalidOperationException("The pointer is confined to a different area.");
            if (input.Action != "move") state.CheckTarget(point);
        }
        CheckButtons();
        if (input.Action == "key" && Down(events[events.Length / 2 - 1].Data.Key.VirtualKey))
            throw new InvalidOperationException("Release the requested key before sending input.");

        // Submit each gesture atomically with its releases. Never repeat a partially inserted gesture, even on cancellation.
        int size = Marshal.SizeOf<InputEvent>();
        token.ThrowIfCancellationRequested();
        int sent = SendInput(events.Length, events, size);
        if (sent == events.Length) return;
        // Chords are [downs..., reversed ups...]. If insertion stopped partway through
        // the downs, skip the remaining downs AND the releases of keys never injected.
        int start = input.Action == "key" ? Math.Max(sent, events.Length - sent) : sent;
        int end = start;
        while (end < events.Length && events[end].IsRelease) end++;
        if (end > start)
        {
            Array.Copy(events, start, events, 0, end - start);
            if (SendInput(end - start, events, size) != end - start)
                throw new InvalidOperationException("Windows interrupted input and could not release all keys or buttons.");
        }
        throw new InvalidOperationException("Windows blocked or interrupted desktop input.");
    }

    private static bool Down(int key) => GetAsyncKeyState(key) < 0;

    private static void CheckButtons()
    {
        // VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2, VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN.
        foreach (var key in (ReadOnlySpan<int>)[1, 2, 4, 5, 6, 0x10, 0x11, 0x12, 0x5B, 0x5C])
            if (Down(key)) throw new InvalidOperationException("Release mouse buttons and modifier keys before sending input.");
    }

    private static InputEvent[] Pointer(ScreenState state, DesktopSnapshot screen, DesktopInput input, out Point target)
    {
        var bounds = state.Bounds;
        // Map JPEG pixel centers to physical pixels relative to the virtual origin, which can have negative coordinates.
        int x = (int)((2L * input.X + 1) * bounds.Width / (2L * screen.Width));
        int y = (int)((2L * input.Y + 1) * bounds.Height / (2L * screen.Height));
        var point = new Point(bounds.Left + x, bounds.Top + y);
        if (bounds.Width > 65536 || bounds.Height > 65536 || !state.Monitors.Any(m => m.Bounds.Contains(point)))
            throw new InvalidOperationException("The requested pixel is not reachable on the desktop.");
        target = point;

        // SendInput uses 16-bit absolute coordinates over the *whole* virtual desktop, not the primary display.
        int Absolute(int pixel, int extent) => (int)((pixel * 65536L + 32768 + (extent - 1) / 2) / extent);
        var move = Mouse(0xC001 /* ABSOLUTE | VIRTUALDESK | MOVE */, Absolute(x, bounds.Width), Absolute(y, bounds.Height));
        return input.Action switch
        {
            "move" => [move],
            "click" => [move, Mouse(LeftDown), Mouse(LeftUp)],
            "doubleClick" => [move, Mouse(LeftDown), Mouse(LeftUp), Mouse(LeftDown), Mouse(LeftUp)],
            "rightClick" => [move, Mouse(RightDown), Mouse(RightUp)],
            "scroll" => [move, Mouse(0x0800 /* WHEEL */, wheel: input.Delta * 120)],
            _ => throw new ArgumentException("Unknown pointer action."),
        };
    }

    private static InputEvent[] UnicodeText(string text)
    {
        var events = new InputEvent[2 * text.Length];
        for (int i = 0; i < text.Length; i++)
        {
            // KEYEVENTF_UNICODE takes UTF-16 code units, including both halves of a surrogate pair.
            events[2 * i] = Keyboard(0, text[i], Unicode);
            events[2 * i + 1] = Keyboard(0, text[i], Unicode | KeyUp);
        }
        return events;
    }

    private static InputEvent[] Chord(string text)
    {
        var parts = text.Split('+');
        if (parts.Length > 4) throw new ArgumentException("Invalid key chord.");
        var events = new InputEvent[2 * parts.Length];
        for (int i = 0; i < parts.Length; i++)
        {
            string name = parts[i].Trim().ToUpperInvariant();
            ushort key = i == parts.Length - 1 ? MainKey(name) : (ushort)(name switch
            {
                "CTRL" => 0x11, "ALT" => 0x12, "SHIFT" => 0x10,
                _ => throw new ArgumentException("Invalid key modifier."),
            });
            for (int j = 0; j < i; j++)
                if (events[j].Data.Key.VirtualKey == key) throw new ArgumentException("Duplicate key modifier.");
            // Page Up to Down, Insert and Delete.
            uint flags = key is >= 0x21 and <= 0x28 or 0x2D or 0x2E ? 1u /* EXTENDEDKEY */ : 0;
            events[i] = Keyboard(key, 0, flags);
            events[events.Length - 1 - i] = Keyboard(key, 0, flags | KeyUp);
        }
        return events;
    }

    private static ushort MainKey(string name) => name switch
    {
        [(>= 'A' and <= 'Z') or (>= '0' and <= '9')] => name[0],
        "ENTER" => 0x0D, "ESCAPE" => 0x1B, "BACKSPACE" => 0x08, "DELETE" => 0x2E,
        "SPACE" => 0x20, "TAB" => 0x09, "HOME" => 0x24, "END" => 0x23,
        "PAGEUP" => 0x21, "PAGEDOWN" => 0x22, "UP" => 0x26, "DOWN" => 0x28,
        "LEFT" => 0x25, "RIGHT" => 0x27, "INSERT" => 0x2D,
        "F1" => 0x70, "F2" => 0x71, "F3" => 0x72, "F4" => 0x73,
        "F5" => 0x74, "F6" => 0x75, "F7" => 0x76, "F8" => 0x77,
        "F9" => 0x78, "F10" => 0x79, "F11" => 0x7A, "F12" => 0x7B,
        _ => throw new ArgumentException("Unsupported key."),
    };

    /// <summary>The focused window when it is <paramref name="container"/> or inside it, whichever process owns it.</summary>
    private static nint FocusWithin(nint container)
    {
        var info = new GuiThreadInfo { Size = Marshal.SizeOf<GuiThreadInfo>() };
        // Thread id 0 = the foreground thread (the one that owns the focus window).
        return container != 0 && GetGUIThreadInfo(0, ref info) && (info.Focus == container || IsChild(container, info.Focus)) ? info.Focus : 0;
    }

    private const uint LeftDown = 2, LeftUp = 4, RightDown = 8, RightUp = 16, KeyUp = 2, Unicode = 4;
    private static InputEvent Mouse(uint flags, int x = 0, int y = 0, int wheel = 0) => new()
    {
        Data = new Payload { Mouse = new MouseInput { X = x, Y = y, Wheel = wheel, Flags = flags } },
    };
    private static InputEvent Keyboard(ushort key, ushort scan, uint flags) => new()
    {
        Type = 1, Data = new Payload { Key = new KeyInput { VirtualKey = key, Scan = scan, Flags = flags } },
    };

    [StructLayout(LayoutKind.Sequential)]
    private struct InputEvent
    {
        public int Type;
        public Payload Data;
        public readonly bool IsRelease => Type == 1 ? (Data.Key.Flags & KeyUp) != 0 : (Data.Mouse.Flags & (LeftUp | RightUp)) != 0;
    }
    [StructLayout(LayoutKind.Explicit)]
    private struct Payload
    {
        [FieldOffset(0)] public MouseInput Mouse;
        [FieldOffset(0)] public KeyInput Key;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput { public int X, Y, Wheel; public uint Flags, Time; public nint ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyInput { public ushort VirtualKey, Scan; public uint Flags, Time; public nint ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        public int Left, Top, Right, Bottom;
        public readonly Rectangle Bounds => Rectangle.FromLTRB(Left, Top, Right, Bottom);
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public int Size, Flags;
        public nint Active, Focus, Capture, MenuOwner, MoveSize, CaretWindow;
        public Rect Caret;
    }

    private delegate bool MonitorProc(nint monitor, nint dc, ref Rect rect, nint data);
    private delegate bool WindowProc(nint window, nint data);
    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(nint dc, nint clip, MonitorProc callback, nint data);
    [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(nint monitor, int type, out uint x, out uint y);
    [DllImport("user32.dll")] private static extern nint GetDC(nint window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(nint window, nint dc);
    [DllImport("gdi32.dll")] private static extern int SetStretchBltMode(nint dc, int mode);
    [DllImport("gdi32.dll")] private static extern bool SetBrushOrgEx(nint dc, int x, int y, nint previous);
    [DllImport("gdi32.dll")] private static extern bool StretchBlt(nint destination, int x, int y, int width, int height,
        nint source, int left, int top, int sourceWidth, int sourceHeight, uint operation);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern bool GetClipCursor(out Rect clip);
    [DllImport("user32.dll")] private static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowProc callback, nint data);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(nint window, out Rect rect);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(nint window, int attribute, out int value, int size);
    [DllImport("user32.dll", ExactSpelling = true)] private static extern nint SendMessageTimeoutW(nint window, uint message,
        nuint wParam, nint lParam, uint flags, uint timeout, out nuint result);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(nint window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out uint processId);
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
    [DllImport("user32.dll")] private static extern bool IsChild(nint parent, nint window);
    [DllImport("user32.dll")] private static extern nint GetAncestor(nint window, uint flags);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(nint window);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint window);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern int SendInput(int count, [In] InputEvent[] events, int size);
}
