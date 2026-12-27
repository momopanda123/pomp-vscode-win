using System.Diagnostics;
using System.Runtime.InteropServices;
using Pomp.Features;
using Pomp.VSCode.Host.Hosting;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host;

internal static class Program
{
    public static async Task<int> Main(string[] args)
    {
        Console.SetError(new StreamWriter(Console.OpenStandardError()) { AutoFlush = true }); // UTF-8, as the extension reads it.
        if (args is ["--sync-history", var root, var data]) return ExchangeHistory(root, data);
        // Screen, mouse and caret positions are physical pixels, as VS Code itself uses them.
        SetProcessDpiAwarenessContext(-4 /* per monitor, version 2 */);
        var output = Console.OpenStandardOutput();
        var input = Console.OpenStandardInput();
        Console.SetOut(Console.Error);
        using var stop = new CancellationTokenSource();
        using var rpc = new JsonRpcServer(input, output);
        using var host = new VsCodeHostApplication(rpc);
        try
        {
            using var parent = MonitorParent(args, stop);
            await rpc.RunAsync(host.HandleAsync, stop.Token);
            return 0;
        }
        catch (IOException) when (stop.IsCancellationRequested) { return 0; }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex);
            return 1;
        }
    }

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(nint context);

    private static int ExchangeHistory(string root, string data)
    {
        try
        {
            if (!Path.IsPathFullyQualified(root) || !Path.IsPathFullyQualified(data) || !Directory.Exists(root) || !Directory.Exists(data))
                throw new ArgumentException("Expected an existing workspace and profile data directory.");
            using var owner = WorkspaceLock.TryAcquire(root, out var warning);
            if (owner == null) throw new IOException(warning);
            // The Visual Studio host does not hold a lifetime writer lock. A running VS may still own a journal.
            var instances = Process.GetProcessesByName("devenv");
            foreach (var process in instances) process.Dispose();
            if (instances.Length > 0) throw new InvalidOperationException("Close Visual Studio before synchronizing POMP history.");
            var vsData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Pomp");
            Console.WriteLine(ProjectHistory.Exchange(root, vsData, data));
            return 0;
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException or
            ArgumentException or InvalidOperationException or Newtonsoft.Json.JsonException or OverflowException or FormatException)
        {
            Console.Error.WriteLine(ex.Message);
            return 2;
        }
    }

    private static Process? MonitorParent(string[] args, CancellationTokenSource stop)
    {
        if (args.Length == 0) return null;
        if (args.Length != 2 || args[0] != "--parent-pid" || !int.TryParse(args[1], out var pid) || pid <= 0 || pid == Environment.ProcessId)
            throw new ArgumentException("Expected --parent-pid <pid>.");
        Process process;
        try { process = Process.GetProcessById(pid); }
        catch (ArgumentException) { stop.Cancel(); return null; }
        process.Exited += (_, _) => stop.Cancel();
        process.EnableRaisingEvents = true;
        if (process.HasExited) stop.Cancel();
        return process;
    }
}
