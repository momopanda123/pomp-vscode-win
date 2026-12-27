using System.Diagnostics;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Hosting;
using Pomp.Json;
using Pomp.Tools;
using Pomp.VSCode.Host.Hosting;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>Exceptions for host-selected documents only. WebUI may reference only the scoped user advisor.</summary>
internal sealed class HostEditorFiles(HostPaths paths)
{
    private readonly PathGuard _profile = new(Path.Combine(paths.ProfileDirectory, ".pomp"));
    private readonly string _agent = Path.Combine(paths.ProfileDirectory, ".omp", "agent");
    private readonly string _exports = Path.Combine(paths.DataDirectory, "exports");
    private readonly string _skills = Path.Combine(paths.ExtensionDirectory, OmpExtensionArguments.PackageDirectoryName, "catalog", "skills");
    private static readonly StringComparison Comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    public bool IsUserAdvisor(string path) =>
        Path.GetFileName(path) is "WATCHDOG.yml" or "WATCHDOG.yaml" &&
        string.Equals(Path.GetDirectoryName(path), _agent, Comparison) && DirectFile(path);

    public bool Allows(string path)
    {
        if (!Path.IsPathFullyQualified(path) || Path.GetDirectoryName(path) is not string folder) return false;
        if (IsUserAdvisor(path)) return true;
        var name = Path.GetFileName(path);
        return (_profile.TryResolve(path, out _, out _) ||
            string.Equals(folder, _exports, Comparison) && Regex.IsMatch(name, @"\Aadvisor-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{8}-[0-9]{6}\.md\z") ||
            name == "SKILL.md" && string.Equals(Path.GetDirectoryName(folder), _skills, Comparison) &&
                Regex.IsMatch(Path.GetFileName(folder), @"\A[a-z0-9-]{2,64}\z")) && DirectFile(path);
    }

    private static bool DirectFile(string path)
    {
        // Unlike a workspace, these nested roots are not themselves trusted junctions.
        if (!string.Equals(Path.GetFullPath(path), path, Comparison)) return false;
        for (string? entry = path; entry != null; entry = Path.GetDirectoryName(entry))
            if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0) return false;
        return File.Exists(path);
    }
}

internal sealed class VsCodeEditorAdapter(WorkspaceRpc rpc, HostEditorFiles? files = null) : IEditorAdapter
{
    public async Task<ActiveDocumentInfo?> GetActiveDocumentAsync(CancellationToken token)
    {
        var item = await rpc.ReadAsync<JObject>("editor.getActiveDocument", new { }, token);
        if (item == null || !rpc.Guard.TryResolve(item.Value<string>("path"), out var path, out _)) return null;
        var document = PompJson.ToObject<ActiveDocumentInfo>(item)!;
        document.Path = path;
        document.Caret = Position("caret") ?? document.Caret;
        document.SelectionStart = Position("selectionStart");
        document.SelectionEnd = Position("selectionEnd");
        return document;
        TextPosition? Position(string key) => item.Value<int?>(key + "Line") is int line
            ? new() { Line = line, Column = item.Value<int?>(key + "Column") ?? 1 } : null;
    }

    public async Task<IReadOnlyList<OpenDocumentInfo>> GetOpenDocumentsAsync(CancellationToken token)
    {
        var rows = await rpc.CallAsync<JArray>("editor.getOpenDocuments", new { }, token);
        var documents = new OpenDocumentInfo[rows.Count];
        for (int i = 0; i < rows.Count; i++)
        {
            // Never deserialize a missing dirty flag as false or silently discard a malformed row.
            if (rows[i] is not JObject row || row["path"] is not JValue { Value: string path } ||
                !Path.IsPathFullyQualified(path) || !rpc.Guard.IsInsideRoot(Path.GetFullPath(path)) ||
                row["isDirty"] is not JValue { Value: bool dirty } || row["documentVersion"]?.Type != JTokenType.Integer ||
                row.Value<int?>("documentVersion") is not int version || version < 1)
                throw new InvalidDataException("VS Code returned an incomplete open document snapshot.");
            documents[i] = new() { Path = path, IsDirty = dirty, DocumentVersion = version };
        }
        return documents;
    }

    public async Task<bool> OpenDocumentAsync(string path, int? line, CancellationToken token)
    {
        var resolved = files?.Allows(path) == true ? path : rpc.Resolve(path);
        return (await rpc.CallAsync<JObject>("editor.openDocument", new { path = resolved, line }, token)).Value<bool>("opened");
    }

    public async Task<CommandExecutionResult> ExecuteCommandAsync(string commandName, string? arguments, CancellationToken token)
    {
        if (!string.IsNullOrEmpty(arguments) || commandName is not ("editor.action.showHover" or "workbench.action.showAllSymbols" or "workbench.action.gotoSymbol" or "workbench.action.focusActiveEditorGroup" or "workbench.actions.view.problems"))
            return new() { Error = "Command is not allowed by POMP for VS Code." };
        var r = await rpc.CallAsync<JObject>("editor.executeCommand", new { commandName, arguments }, token);
        return new() { Succeeded = r.Value<bool>("succeeded"), Error = r.Value<string>("message") };
    }
}

internal sealed class VsCodeErrorListAdapter(WorkspaceRpc rpc) : IObservableErrorListAdapter
{
    public event EventHandler? Changed;
    public void Invalidate() => Changed?.Invoke(this, EventArgs.Empty);
    public async Task<IReadOnlyList<ErrorListItem>> ReadAsync(ErrorListFilter filter, CancellationToken token)
    {
        if (filter.WorkspaceRoot != null) rpc.CheckRoot(filter.WorkspaceRoot);
        return await rpc.CallAsync<ErrorListItem[]>("diagnostics.read", new { filter = new
        {
            filter.Severities, maxResults = filter.MaxItems > 0 ? Math.Min(filter.MaxItems, 20000) : 20000,
            workspaceOnly = true, filter.Project, filter.OrderByLocation,
        } }, token);
    }
}

internal sealed class VsCodeBookmarkAdapter(WorkspaceRpc rpc, Func<string> activeSession) : IBookmarkAdapter
{
    private string Owner => EditorSessionScope.Current?.SessionId ?? activeSession();
    public async Task<IReadOnlyList<BookmarkInfo>> ListAsync(CancellationToken token) =>
        await rpc.CallAsync<BookmarkInfo[]>("bookmarks.list", new { sessionId = Owner }, token);
    public async Task<bool> NavigateAsync(BookmarkInfo bookmark, CancellationToken token) =>
        (await rpc.CallAsync<JObject>("bookmarks.navigate", new { file = rpc.Resolve(bookmark.File), bookmark.Line, bookmark.Name, sessionId = Owner }, token)).Value<bool>("navigated");
    /// <summary>The extension opens the file, centers the line and keeps the bookmark in the conversation's folder.</summary>
    public async Task<BookmarkAddResult> AddAsync(string file, int line, CancellationToken token)
    {
        var r = await rpc.CallAsync<JObject>("bookmarks.add", new { file = rpc.Resolve(file), line, sessionId = Owner, title = EditorSessionScope.Current?.SessionTitle }, token);
        return r.Value<bool>("added") ? BookmarkAddResult.Added
            : r.Value<string>("error") == null ? BookmarkAddResult.AlreadyPresent : BookmarkAddResult.Unavailable;
    }
}

internal sealed class VsCodeBuildAdapter(WorkspaceRpc rpc, VsCodeTasks tasks) : IBuildAdapter
{
    public async Task<BuildResult> BuildAsync(BuildRequest request, CancellationToken token)
    {
        var pair = request.Configuration?.Split('|', 2, StringSplitOptions.TrimEntries);
        var plan = tasks.Approved.Plan;
        using var turn = await tasks.EnterAsync(request.Progress, token);
        var build = rpc.CallAsync<BuildResult>("build.run", new { target = request.Project, plan.Project, plan.Signature, configuration = pair?[0], platform = pair?.ElementAtOrDefault(1) },
            token, TimeSpan.FromHours(1) + TimeSpan.FromSeconds(20));
        try
        {
            var started = Stopwatch.StartNew();
            var hinted = false;
            // Starting a task can wait in a VS Code prompt (save changes, a task input).
            while (await Task.WhenAny(build, Task.Delay(VsCodeTasks.PollInterval, token)) != build && (await tasks.StateAsync(token)).Starting)
            {
                if (hinted || started.Elapsed < TimeSpan.FromSeconds(10)) continue;
                hinted = true;
                request.Progress?.Report("Waiting for VS Code to start the build; a VS Code dialog may be waiting for an answer");
            }
            if (!build.IsCompleted) request.Progress?.Report("Building");
            return await build;
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { throw new OperationCanceledException("The build was cancelled in VS Code.", token); }
    }
}

internal sealed class VsCodeOutputAdapter(WorkspaceRpc rpc) : IOutputWindowAdapter
{
    public async Task<string?> ReadPaneAsync(string paneName, int maxLines, CancellationToken token) =>
        (await rpc.CallAsync<JObject>("output.readPane", new { paneName, maxLines }, token)).Value<string>("text");
}

internal sealed class VsCodeDebuggerAdapter(WorkspaceRpc rpc) : IDebuggerAdapter
{
    public async Task<IReadOnlyList<BreakpointInfo>> ListBreakpointsAsync(BreakpointFilter? filter, CancellationToken token)
    {
        var rows = await rpc.CallAsync<BreakpointInfo[]>("debugger.listBreakpoints", new { filePath = filter?.File }, token);
        return filter?.EnabledOnly == true ? rows.Where(r => r.Enabled).ToArray() : rows;
    }
    public Task<BreakpointInfo> AddBreakpointAsync(BreakpointSpec spec, CancellationToken token)
    {
        if (spec.ConditionWhenChanged || spec.BreakWhenLogged || spec.HitCountMode != BreakpointHitCountMode.Equal)
            throw new NotSupportedException("VS Code cannot represent this breakpoint condition or log mode.");
        return rpc.CallAsync<BreakpointInfo>("debugger.addBreakpoint", spec, token);
    }
    public async Task<bool> RemoveBreakpointAsync(string file, int line, CancellationToken token) =>
        (await rpc.CallAsync<JObject>("debugger.removeBreakpoint", new { file = rpc.Resolve(file), line }, token)).Value<bool>("removed");
    public async Task<bool> SetBreakpointEnabledAsync(string file, int line, bool enabled, CancellationToken token) =>
        (await rpc.CallAsync<JObject>("debugger.setBreakpointEnabled", new { file = rpc.Resolve(file), line, enabled }, token)).Value<bool>("updated");
    public Task<DebugState> GetDebugStateAsync(int maxFrames, bool includeLocals, CancellationToken token) =>
        rpc.CallAsync<DebugState>("debugger.getDebugState", new { maxFrames, includeLocals }, token);
    public Task<DebugState> ControlAsync(DebugAction action, CancellationToken token) =>
        rpc.CallAsync<DebugState>("debugger.control", new { action }, token);
}
