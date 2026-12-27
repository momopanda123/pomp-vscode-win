using System.Text;
using System.Text.RegularExpressions;
using Pomp.Bridge;
using Pomp.Diagnostics;
using Pomp.Hosting;
using Pomp.Tools;

namespace Pomp.VSCode.Host.Hosting;

/// <summary>Reply of <c>host/engineVersion</c>.</summary>
/// <param name="Source"><c>settings</c>, <c>PATH</c> or <c>well-known</c>.</param>
/// <param name="Error">Why omp cannot be used or its version is unknown. Null when it is simply not installed yet.</param>
internal sealed record OmpStatus(bool Found, string? Source, string? Version, string? Path, string? Error);

/// <summary>Finds the user's own omp and asks for its version. Never installs or starts an agent session.</summary>
internal static class OmpInspector
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(20);

    // Resolving and Process.Start block on the disk and the virus scanner.
    public static Task<OmpStatus> InspectAsync(string? configuredPath, string? workspaceRoot, string dataDirectory, IPompLogger logger, CancellationToken token) => Task.Run(async () =>
    {
        var resolution = new OmpExecutableResolver().Resolve(configuredPath, includeRegistryPath: true);
        // A start refuses a broken configured path even when the PC has another omp (OmpInstaller).
        if (resolution.ConfiguredPathProblem != null)
            return new OmpStatus(false, null, null, null, OmpExecutableResolver.DescribeNotFound(resolution));
        if (resolution.Path is not { } path)
            return new OmpStatus(false, null, null, null, null);
        if (workspaceRoot != null && new PathGuard(workspaceRoot).IsInsideRoot(path))
            return new OmpStatus(true, resolution.Source, null, path, WorkspaceSession.WorkspaceProcessLauncher.InsideWorkspace);
        string? version = null, error = null;
        try
        {
            version = await ReadVersionAsync(path, dataDirectory, logger, token);
            if (version == null) error = "omp --version did not report a version.";
        }
        catch (Exception ex) when (!token.IsCancellationRequested)
        {
            error = "Could not read the omp version: " + ex.Message;
        }
        return new OmpStatus(true, resolution.Source, version, path, error);
    }, token);

    private static async Task<string?> ReadVersionAsync(string path, string dataDirectory, IPompLogger logger, CancellationToken token)
    {
        Directory.CreateDirectory(dataDirectory);
        // Disposing the process kills it, which also ends reads that were abandoned at the time limit.
        using var process = new SystemOmpProcessLauncher(logger).Start(new OmpLaunchOptions { ExecutablePath = path, WorkingDirectory = dataDirectory, Arguments = { "--version" } });
        process.StandardInput.Dispose();
        var buffer = new char[4096];
        var output = new StreamReader(process.StandardOutput, Encoding.UTF8).ReadBlockAsync(buffer, 0, buffer.Length);
        _ = process.StandardError.CopyToAsync(Stream.Null, CancellationToken.None);
        var count = await output.WaitAsync(Limit, token);
        var match = Regex.Match(new string(buffer, 0, count), @"(?:^|[/\sv])(\d+\.\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]{1,40})?)", RegexOptions.CultureInvariant);
        return match.Success ? match.Groups[1].Value : null;
    }
}
