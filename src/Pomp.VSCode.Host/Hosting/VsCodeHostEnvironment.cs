using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Diagnostics;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Hosting;

/// <param name="WindowProcessId">The process that owns the VS Code windows.</param>
internal sealed record HostPaths(string ExtensionDirectory, string DataDirectory, string ProfileDirectory, string VsVersion, int WindowProcessId = 0);

internal sealed class VsCodeHostEnvironment(HostPaths paths, WorkspaceRpc rpc, VsCodePompSettings settings, VsCodeSupportedTools tools)
    : IPompHostEnvironment, IPompProfileEnvironment, IPompHostRuntimeInfo, IPompHostHelp, IPompToolAllowlist,
      IPompFilePicker, IFilePreviewPresenter, IPompRecycleBin, IDesktopControl, IBackgroundTaskNotifications
{
    public string HostVersion => typeof(VsCodeHostEnvironment).Assembly.GetName().Version!.ToString(3);
    public string VsVersion => paths.VsVersion;
    public string ExtensionDirectory => paths.ExtensionDirectory;
    public string DataDirectory => paths.DataDirectory;
    public string ProfileDirectory => paths.ProfileDirectory;
    public string UserTeamsDirectory => Path.Combine(DataDirectory, "teams");
    public string HostKind => "vscode";
    public string DiskEditPolicy => settings.DiskEditPolicy;

    public string ApplicationName => "VS Code";
    public string SettingsLocation => "VS Code Settings > Extensions > POMP (VSCode-Win) (@ext:momopanda123.pomp-vscode-windows)";
    public string ShortcutsLocation => "VS Code Settings > Extensions > POMP > Shortcuts (pomp.shortcuts); a blank value means no key";
    public string EditorShortcutGroup => "vsCode";
    public string MouseHelp => "Right-click in the editor or Explorer for the POMP submenu. Open the chat from the POMP Activity Bar icon.";
    public string PermissionHelp => "Use POMP: Manage Always-Allowed Permissions to revoke grants.";
    public string ShortcutNote => "Keys set directly in VS Code Keyboard Shortcuts override these and are not listed here. 'none' means unassigned.";
    public bool IsToolAllowed(string toolName) => tools.Allows(toolName);
    public Task<string> GetWorkspaceRootAsync(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        rpc.Lifetime.ThrowIfCancellationRequested();
        return Task.FromResult(rpc.Root);
    }
    public void ShowLog() => rpc.Notify("host/showLog", new { });
    public void ShowSettings() => rpc.Notify("host/showSettings", new { });

    public async Task<IReadOnlyList<string>> PickFilesAsync(string? initialDirectory, string title, string? filter, bool multiselect, CancellationToken token)
    {
        var filters = new Dictionary<string, string[]>();
        var entries = filter?.Split('|') ?? [];
        for (var i = 1; i < entries.Length; i += 2)
        {
            var extensions = entries[i].Split(';').Select(e => e.Trim().TrimStart('*', '.')).Where(e => e.Length != 0).ToArray();
            if (extensions.Length > 0) filters[entries[i - 1]] = extensions;
        }
        var reply = await rpc.CallAsync<JObject>("ui.pickFiles", new { initialDirectory, title, canSelectMany = multiselect, filters = filters.Count == 0 ? null : filters },
            token, Timeout.InfiniteTimeSpan);
        return reply["files"]?.ToObject<string[]>() ?? [];
    }

    public async Task ShowPreviewAsync(string fullPath, string workspaceRoot, CancellationToken token)
    {
        rpc.CheckRoot(workspaceRoot);
        var path = FilePreview.Resolve(rpc.Root, fullPath);
        var reply = await rpc.CallAsync<JObject>("ui.showPreview", new { path }, token);
        if (reply.Value<bool?>("shown") != true) throw new IOException("VS Code could not show the file preview.");
    }

    public async Task RecycleAsync(IReadOnlyList<string> pathsToRecycle, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var paths = pathsToRecycle.Select(rpc.Resolve).ToArray();
        if (paths.Contains(rpc.Root, StringComparer.OrdinalIgnoreCase)) throw new UnauthorizedAccessException("Cannot recycle the workspace root.");
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        try { await WindowsRecycleBin.MoveAsync(paths); }
        catch (Exception ex) when (ex is COMException or IOException or UnauthorizedAccessException or NotSupportedException)
        {
            throw new InvalidOperationException(PompLanguage.Pick("대화 파일을 휴지통으로 옮기지 못했어요.", "Could not move the conversation files to the Recycle Bin."), ex);
        }
    }

    public Task UpdateBackgroundTasksAsync(string summary, string? notice, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var tasks = string.IsNullOrWhiteSpace(summary) ? Array.Empty<object>() : [new { id = "omp", title = summary, status = "running" }];
        rpc.Notify("host/backgroundTasks", new { tasks, notice });
        return Task.CompletedTask;
    }

    private void RequireDesktopConsent(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        rpc.Lifetime.ThrowIfCancellationRequested();
        if (!OperatingSystem.IsWindows() || !Environment.UserInteractive || settings.ComputerUse.Policy != ComputerUsePolicy.PerConversation)
            throw new UnauthorizedAccessException("Screen control requires explicit consent on the local desktop.");
    }

    public DesktopSnapshot Capture(CancellationToken token)
    {
        RequireDesktopConsent(token);
        return WindowsDesktop.Capture(token);
    }
    public void Input(DesktopSnapshot screen, DesktopInput input, CancellationToken token)
    {
        RequireDesktopConsent(token);
        WindowsDesktop.Input(screen, input, paths.WindowProcessId, token);
    }
}

/// <summary>The extension adds the time and writes the POMP output channel and the log file.</summary>
internal sealed class VsCodeLogger(IJsonRpcPeer peer) : IPompLogger
{
    private static readonly PompLogLevel Minimum = Environment.GetEnvironmentVariable("POMP_LOG_DEBUG") == "1" ? PompLogLevel.Debug : PompLogLevel.Info;

    public void Log(PompLogLevel level, string message, Exception? exception = null)
    {
        if (level >= Minimum) peer.Notify("host/log", new { level = level.ToString().ToLowerInvariant(), message, exception = exception?.ToString() });
    }
}

internal sealed class ModelShareCertificateFactory : IModelShareCertificateFactory
{
    public byte[] CreatePfx(string commonName, IReadOnlyList<string> dnsNames, IReadOnlyList<IPAddress> ipAddresses, TimeSpan validity, string password)
    {
        using var key = RSA.Create(2048);
        var name = new X500DistinguishedNameBuilder();
        name.AddCommonName(commonName);
        var request = new CertificateRequest(name.Build(), key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        var alternatives = new SubjectAlternativeNameBuilder();
        foreach (var dns in dnsNames) alternatives.AddDnsName(dns);
        foreach (var ip in ipAddresses) alternatives.AddIpAddress(ip);
        request.CertificateExtensions.Add(alternatives.Build());
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, false, 0, true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new("1.3.6.1.5.5.7.3.1") }, true));
        var now = DateTimeOffset.UtcNow;
        using var cert = request.CreateSelfSigned(now.AddMinutes(-5), now.Add(validity));
        return cert.Export(X509ContentType.Pfx, password);
    }
}
