using System.Runtime.InteropServices;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>
/// The Korean input mode of the message field, as in the Visual Studio chat window (ChatIme): Chromium's IME context can come back in
/// Latin mode after an application switch. Keeps the mode only, never the text, and touches only a focused window of VS Code itself.
/// </summary>
internal sealed class ComposerIme
{
    private const uint WmImeControl = 0x0283, GetConversion = 1, SetConversion = 2, GetOpen = 5, SetOpen = 6;
    private const int Native = 1, FullShape = 8; // IME_CMODE_NATIVE (Hangul), IME_CMODE_FULLSHAPE.

    private readonly object _gate = new();
    private nint _layout;
    private bool _hangul;

    public static bool IsAction(string? action) => action is "sample" or "hangul" or "latin" or "resume" or "halfwidth";

    public void Observe(string action, int processId)
    {
        lock (_gate)
        {
            if (action == "latin") { _hangul = false; return; }
            var focus = Focused(processId, out var current);
            // VS Code can lose the foreground between a composition event and this message: keep the layout sampled on entry.
            if (focus == 0 && action == "hangul") { _hangul = IsKorean(_layout); return; }
            if (action == "resume" && _hangul && current == _layout)
            {
                RestoreHangul(focus, current);
                return;
            }
            if (IsKorean(current) && Control(focus, GetConversion, 0, out var mode) && (mode & FullShape) != 0)
                Control(focus, SetConversion, mode & ~FullShape, out _);
            if (action == "halfwidth" && current == 0) return;
            _layout = current;
            _hangul = IsKorean(current) && (action == "hangul" || HangulEnabled(focus));
        }
    }

    private static bool IsKorean(nint layout) => (layout & 0xffff) == 0x0412;

    private static bool HangulEnabled(nint focus) =>
        Control(focus, GetOpen, 0, out var open) && open == 1 && Control(focus, GetConversion, 0, out var mode) && (mode & Native) != 0;

    private static void RestoreHangul(nint focus, nint layout)
    {
        if (!IsKorean(layout) || !Control(focus, GetOpen, 0, out var open) || open == 0 && !Control(focus, SetOpen, 1, out _)) return;
        if (Control(focus, GetConversion, 0, out var mode) && ((mode & Native) == 0 || (mode & FullShape) != 0))
            Control(focus, SetConversion, (mode | Native) & ~FullShape, out _);
    }

    /// <summary>The window with the keyboard focus and its thread's layout, or 0 when another application has it.</summary>
    private static nint Focused(int processId, out nint layout)
    {
        layout = 0;
        var foreground = GetForegroundWindow();
        var thread = GetWindowThreadProcessId(foreground, out var owner);
        var info = new GuiThreadInfo { Size = Marshal.SizeOf<GuiThreadInfo>() };
        if (thread == 0 || owner != processId || !GetGUIThreadInfo(thread, ref info) || info.Focus == 0) return 0;
        layout = GetKeyboardLayout(GetWindowThreadProcessId(info.Focus, out _));
        return info.Focus;
    }

    // ImmGetContext cannot address another process's input context. Use its default IME window, with a bounded send.
    private static bool Control(nint focus, uint action, int value, out int answer)
    {
        answer = 0;
        var ime = focus == 0 ? 0 : ImmGetDefaultIMEWnd(focus);
        if (ime == 0 || SendMessageTimeoutW(ime, WmImeControl, action, value, 0x0003 /* SMTO_BLOCK | SMTO_ABORTIFHUNG */, 40, out var result) == 0) return false;
        answer = unchecked((int)result);
        return answer >= 0;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public int Size, Flags;
        public nint Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public int Left, Top, Right, Bottom;
    }

    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int processId);
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
    [DllImport("user32.dll")] private static extern nint GetKeyboardLayout(uint thread);
    [DllImport("imm32.dll")] private static extern nint ImmGetDefaultIMEWnd(nint window);
    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern nint SendMessageTimeoutW(nint window, uint message, nuint wParam, nint lParam, uint flags, uint timeout, out nuint result);
}
