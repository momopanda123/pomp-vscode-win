using System;
using System.Runtime.InteropServices;
using Accessibility;

namespace Pomp.VSCode.Prompt
{
    /// <summary>Where the command was invoked: the VS Code window and the place next to which the question opens, in screen pixels.</summary>
    internal sealed class PromptAnchor
    {
        private const uint ObjectIdCaret = 0xFFFFFFF8;

        private PromptAnchor(IntPtr owner, Rect place) { Owner = owner; Place = place; }

        public IntPtr Owner { get; }
        private Rect Place { get; }

        public static PromptAnchor Capture(int processId, bool caret)
        {
            var owner = OwnerWindow(processId);
            if (owner == IntPtr.Zero || !GetWindowRect(owner, out var window)) window = default;
            if (caret && Caret(owner) is Rect at && window.Contains(at.Left, at.Top)) return new PromptAnchor(owner, at);
            GetCursorPos(out var pointer);
            // The command also runs from the keyboard while the pointer rests somewhere else.
            if (owner != IntPtr.Zero && !window.Contains(pointer.X, pointer.Y))
                pointer = new Point { X = window.Left + (window.Right - window.Left) / 3, Y = window.Top + (window.Bottom - window.Top) / 4 };
            return new PromptAnchor(owner, new Rect { Left = pointer.X, Right = pointer.X, Top = pointer.Y, Bottom = pointer.Y });
        }

        /// <summary>
        /// Moves a measured window below the anchor line, above it when the screen ends there, and always onto that screen;
        /// <paramref name="space"/> screen pixels stay free in between.
        /// </summary>
        public void Position(IntPtr window, double space)
        {
            var gap = (int)Math.Ceiling(space);
            GetWindowRect(window, out var size);
            int width = size.Right - size.Left, height = size.Bottom - size.Top;
            var monitor = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            GetMonitorInfo(MonitorFromPoint(new Point { X = Place.Left, Y = Place.Top }, 2 /* nearest */), ref monitor);
            var work = monitor.Work;
            var y = Place.Bottom + gap;
            if (y + height > work.Bottom) y = Place.Top - gap - height;
            var x = Math.Max(work.Left, Math.Min(Place.Left, work.Right - width));
            SetWindowPos(window, IntPtr.Zero, x, Math.Max(work.Top, y), 0, 0, 0x0001 | 0x0004 | 0x0010 /* no size, no z-order, no activation */);
        }

        /// <summary>Windows only lets the foreground application hand over the keyboard, so join its input queue for the switch.</summary>
        public static void TakeKeyboard(IntPtr window)
        {
            var foreground = GetForegroundWindow();
            if (foreground == window) return;
            var other = GetWindowThreadProcessId(foreground, out _);
            var own = GetCurrentThreadId();
            var joined = other != 0 && other != own && AttachThreadInput(own, other, true);
            try { SetForegroundWindow(window); }
            finally { if (joined) AttachThreadInput(own, other, false); }
        }

        private static IntPtr OwnerWindow(int processId)
        {
            bool Owned(IntPtr window) { GetWindowThreadProcessId(window, out var id); return id == processId; }
            var foreground = GetForegroundWindow();
            if (Owned(foreground)) return foreground;
            var found = IntPtr.Zero;
            EnumWindows((window, _) =>
            {
                if (!IsWindowVisible(window) || GetWindow(window, 4 /* owner */) != IntPtr.Zero || !Owned(window)) return true;
                found = window; // Top-most first.
                return false;
            }, IntPtr.Zero);
            return found;
        }

        // The editor API has no pixel positions. VS Code reports its text caret the way Windows Magnifier reads it.
        private static Rect? Caret(IntPtr window)
        {
            var id = typeof(IAccessible).GUID;
            if (window == IntPtr.Zero || AccessibleObjectFromWindow(window, ObjectIdCaret, ref id, out var found) != 0 || found is not IAccessible caret) return null;
            try
            {
                caret.accLocation(out var left, out var top, out var width, out var height, 0);
                return height > 0 ? new Rect { Left = left, Top = top, Right = left + width, Bottom = top + height } : null;
            }
            catch (COMException) { return null; }
            finally { Marshal.ReleaseComObject(caret); }
        }

        private delegate bool WindowCallback(IntPtr window, IntPtr state);

        [StructLayout(LayoutKind.Sequential)]
        private struct Point { public int X, Y; }

        [StructLayout(LayoutKind.Sequential)]
        private struct Rect
        {
            public int Left, Top, Right, Bottom;
            public readonly bool Contains(int x, int y) => x >= Left && x < Right && y >= Top && y < Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }

        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
        [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint from, uint to, bool attach);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr state);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint relation);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rect);
        [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(Point point, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
        [DllImport("oleacc.dll")] private static extern int AccessibleObjectFromWindow(IntPtr window, uint objectId, ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object? found);
    }
}
