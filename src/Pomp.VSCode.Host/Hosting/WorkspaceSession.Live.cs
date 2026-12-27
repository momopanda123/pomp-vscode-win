using System.Runtime.InteropServices;
using Newtonsoft.Json.Linq;

namespace Pomp.VSCode.Host.Hosting;

internal sealed partial class WorkspaceSession
{
    private void ConfigureLive(JObject settings)
    {
        var buffers = _adapters.Buffers;
        buffers.Follow = settings.Value<bool>("liveFollow");
        buffers.AutoBookmarks = settings.Value<bool>("liveBookmarks");
    }

    /// <summary>How long ago the user last typed or used the mouse, in any window; null when Windows does not say.</summary>
    private static uint? MillisecondsSinceLastInput()
    {
        var info = new LastInputInfo { Size = (uint)Marshal.SizeOf<LastInputInfo>() };
        return GetLastInputInfo(ref info) ? unchecked((uint)Environment.TickCount - info.Time) : null;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo { public uint Size, Time; }

    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LastInputInfo info);
}
