using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using Pomp.Bridge;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

internal sealed record CommandResult(int ExitCode, string Output, string Error, bool Truncated)
{
    public string Combined => string.IsNullOrEmpty(Error) ? Output : (Output + "\n" + Error).Trim();
    public string RequireSuccess()
    {
        if (ExitCode != 0) throw new InvalidOperationException(Combined.Length == 0 ? $"Process exited with code {ExitCode}." : Combined);
        if (Truncated) throw new InvalidDataException("Command output exceeded the safety limit.");
        return Output;
    }
}

internal sealed class WorkspaceProcess(WorkspaceRpc rpc)
{
    // Process.Start's normal Windows search order also probes the current directory. Never execute a workspace-supplied git.exe or dotnet.exe.
    public string? Find(string name)
    {
        var file = OperatingSystem.IsWindows() ? name + ".exe" : name;
        foreach (var item in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var directory = item.Trim('"');
            if (!Path.IsPathFullyQualified(directory)) continue;
            var candidate = Path.GetFullPath(Path.Combine(directory, file));
            if (!rpc.Guard.IsInsideRoot(candidate) && File.Exists(candidate)) return candidate;
        }
        return null;
    }

    public async Task<CommandResult> RunAsync(string name, IEnumerable<string> arguments, CancellationToken token,
        int limit = 1024 * 1024, int timeoutSeconds = 120, bool tail = false, string? workingDirectory = null)
    {
        using var scope = CancellationTokenSource.CreateLinkedTokenSource(rpc.Lifetime, token);
        scope.CancelAfter(TimeSpan.FromSeconds(timeoutSeconds));
        var start = new ProcessStartInfo(Find(name) ?? throw new NotSupportedException($"{name} was not found on PATH."))
        {
            WorkingDirectory = workingDirectory ?? rpc.Root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
        };
        foreach (var argument in arguments) start.ArgumentList.Add(argument);
        if (name == "git")
        {
            foreach (var key in new[] { "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_ASKPASS", "SSH_ASKPASS" })
                start.Environment.Remove(key);
            start.Environment["GIT_TERMINAL_PROMPT"] = "0";
            start.Environment["GCM_INTERACTIVE"] = "Never";
            start.Environment["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes";
            start.Environment["GIT_EDITOR"] = "false";
            start.Environment["GIT_OPTIONAL_LOCKS"] = "0";
            start.Environment["LC_ALL"] = "C";
        }
        if (name == "dotnet")
        {
            start.Environment["DOTNET_CLI_UI_LANGUAGE"] = "en-US";
            start.Environment["DOTNET_NOLOGO"] = "1";
            start.Environment["MSBUILDDISABLENODEREUSE"] = "1";
            start.Environment["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1";
        }
        using var job = WindowsJobObject.TryCreate();
        if (OperatingSystem.IsWindows() && job == null) throw new InvalidOperationException("Windows could not create a process cleanup job.");
        scope.Token.ThrowIfCancellationRequested();
        using var process = Process.Start(start) ?? throw new InvalidOperationException($"Could not start {name}.");
        try
        {
            if (job != null && !job.TryAssign(process, out var error) && !process.HasExited) throw new Win32Exception(error);
            process.StandardInput.Close();
            var stdout = CaptureAsync(process.StandardOutput, limit, tail, scope.Token);
            var stderr = CaptureAsync(process.StandardError, 32768, true, scope.Token);
            await process.WaitForExitAsync(scope.Token);
            job?.Terminate();
            var output = await stdout;
            var errors = await stderr;
            return new(process.ExitCode, output.Text, errors.Text, output.Truncated);
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested && !rpc.Lifetime.IsCancellationRequested)
        {
            throw new TimeoutException($"{name} exceeded its {timeoutSeconds}s timeout.");
        }
        finally
        {
            if (!process.HasExited)
            {
                if (job?.Terminate() != true || !process.HasExited)
                {
                    try { process.Kill(entireProcessTree: true); }
                    catch (InvalidOperationException) when (process.HasExited) { }
                }
                await process.WaitForExitAsync();
            }
        }
    }

    private static async Task<(string Text, bool Truncated)> CaptureAsync(StreamReader stream, int limit, bool tail, CancellationToken token)
    {
        var text = new StringBuilder();
        var buffer = new char[8192];
        bool truncated = false;
        while (await stream.ReadAsync(buffer.AsMemory(), token) is var count && count != 0)
        {
            if (text.Length + count > limit) truncated = true;
            text.Append(buffer, 0, tail ? count : Math.Min(count, limit - text.Length));
            if (text.Length > limit) text.Remove(0, text.Length - limit);
        }
        return (text.ToString(), truncated);
    }
}
