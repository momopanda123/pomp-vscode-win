using System.Globalization;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Bridge;
using Pomp.Diagnostics;
using Pomp.Features.ModelShare;
using Pomp.Hosting;
using Pomp.Ui;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Hosting;

internal sealed partial class WorkspaceSession : IDisposable
{
    private readonly WorkspaceLock _owner;
    private readonly CancellationTokenSource _lifetime = new();
    private readonly WorkspaceRpc _rpc;
    private readonly VsCodeHostEnvironment _environment;
    private readonly IPompLogger _logger;
    private readonly VsCodePompSettings _settings;
    private readonly VsCodeAdapterFactory _adapters;
    private readonly JsonRpcUiChannel _ui;
    private readonly ModelShareService _share;
    private readonly PompConversationHost _host;
    private readonly object _state = new();
    private IOmpProcessBridge? _activeBridge;
    private PompSession? _knowledgeSession;
    private bool _attached;
    private bool _engineRequested;
    private int _restartVersion;
    private bool _disposed;
    public VsCodeSupportedTools Tools { get; }
    public string[] Capabilities { get; }
    public string State => _host.ActiveSession.Bridge.State.ToString().ToLowerInvariant();
    public CancellationToken Lifetime => _rpc.Lifetime;
    public bool WorkAtRisk => _host.HasWorkAtRisk;
    private string SessionId => _host.EditorSessionContext.SessionId;

    public WorkspaceSession(IJsonRpcPeer peer, string root, long generation, HostPaths paths, JObject settings, IReadOnlySet<string> capabilities,
        WorkspaceLock owner, IPompLogger logger)
    {
        _owner = owner;
        _logger = logger;
        _rpc = new(peer, root, generation, _lifetime.Token);
        var editorFiles = new HostEditorFiles(paths);
        _ui = new JsonRpcUiChannel(_rpc, editorFiles);
        _settings = new VsCodePompSettings(paths.DataDirectory, settings, _rpc);
        var dotnet = new DotNetWorkspace(_rpc);
        bool hasDotnet = dotnet.Available;
        bool hasGit = dotnet.Cli.Find("git") != null;
        _adapters = new VsCodeAdapterFactory(_rpc, dotnet, logger, () => SessionId, editorFiles);
        Tools = new(capabilities, hasDotnet, hasGit, _adapters.IsolatedRunner.Available);
        Capabilities = capabilities.Where(c => c switch
        {
            "dotnet" => hasDotnet, "tests" => true, "git" => hasGit,
            "editor" or "buffers" or "diagnostics" or "liveEdits" or "bookmarks" or "inline" or "build" or "debugger" or "output" or "workTargets" => true, _ => false,
        }).Concat(["chat", "knowledge", "teams", "acp", "workflows", "mcp", "remote", "computer"]).ToArray();
        _environment = new VsCodeHostEnvironment(paths, _rpc, _settings, Tools);
        var launcher = new WorkspaceProcessLauncher(_rpc, logger);
        ConfigureLive(settings);
        _share = new ModelShareService(_environment, _settings, launcher, new ModelShareCertificateFactory(), logger);
        try
        {
            _host = new PompConversationHost(_settings, _environment, _adapters, logger, () => Tools.CreateRegistry(_adapters, _environment, logger), launcher, _share);
            _host.ActiveSessionChanged += OnSessionChanged;
            _ui.MessageReceived += OnUiMessage;
        }
        catch
        {
            _share.Dispose();
            _adapters.Dispose();
            _lifetime.Dispose();
            throw;
        }
    }

    // Every path through Core, including login/model-sharing helpers and automatic reconnects, is bound to this workspace.
    // The programs are the user's own: omp, the PowerShell and bun that install it, and the Antigravity CLI. The workspace never supplies one.
    internal sealed class WorkspaceProcessLauncher(WorkspaceRpc rpc, IPompLogger logger) : IOmpProcessLauncher
    {
        internal const string InsideWorkspace = "A program inside the workspace folder cannot run as the POMP agent.";
        private readonly SystemOmpProcessLauncher _launcher = new(logger);
        public IOmpProcess Start(OmpLaunchOptions options)
        {
            rpc.Lifetime.ThrowIfCancellationRequested();
            // Windows would also look for an unqualified name in the current directory.
            if (!Path.IsPathFullyQualified(options.ExecutablePath)) throw new UnauthorizedAccessException("Expected the full path of the program to run.");
            if (rpc.Guard.IsInsideRoot(Path.GetFullPath(options.ExecutablePath))) throw new UnauthorizedAccessException(InsideWorkspace);
            // Anything else is omp: the user may have configured one with another file name.
            if (Path.GetFileName(options.ExecutablePath).ToLowerInvariant() is not ("powershell.exe" or "bun.exe" or "agy.exe"))
                options.Environment["POMP_ROOT_GENERATION"] = rpc.Generation.ToString(CultureInfo.InvariantCulture);
            return _launcher.Start(options);
        }
    }

    public void Start()
    {
        OnSessionChanged(this, EventArgs.Empty);
        _share.StartIfEnabled();
        // Messenger remote control works without the chat view. Otherwise the engine starts once the chat page has loaded.
        if (PompConversationHost.HasEnabledRemoteConnectors(_environment.DataDirectory)) _ = StartEngineAsync();
    }

    /// <summary>Does nothing while the engine runs or after it failed.</summary>
    private async Task StartEngineAsync()
    {
        _engineRequested = true;
        try
        {
            await _host.EnsureStartedAsync(Lifetime);
            PublishStatus();
        }
        catch (OperationCanceledException) when (Lifetime.IsCancellationRequested) { }
        catch (Exception ex) { _logger.Error("Could not start POMP.", ex); }
    }

    /// <summary>Restarts once the launch settings have stayed unchanged for a moment, as PompServices does. An engine that never ran reads them at its start.</summary>
    private async Task RestartLaterAsync()
    {
        if (!_engineRequested) return;
        var version = Interlocked.Increment(ref _restartVersion);
        try
        {
            await Task.Delay(750, Lifetime);
            if (version != Volatile.Read(ref _restartVersion)) return;
            _logger.Info("Restarting the agent session because a launch setting changed.");
            await _host.RestartAsync(Lifetime);
        }
        catch (OperationCanceledException) when (Lifetime.IsCancellationRequested) { }
        catch (Exception ex) { _logger.Error("Restarting the agent session failed.", ex); }
    }

    private void OnSessionChanged(object? sender, EventArgs e)
    {
        lock (_state)
        {
            if (_disposed) return;
            if (_activeBridge != null) _activeBridge.StateChanged -= OnBridgeChanged;
            if (_knowledgeSession != null) _knowledgeSession.KnowledgeChanged -= OnKnowledgeChanged;
            _knowledgeSession = _host.ActiveSession;
            _knowledgeSession.KnowledgeChanged += OnKnowledgeChanged;
            _activeBridge = _knowledgeSession.Bridge;
            _activeBridge.StateChanged += OnBridgeChanged;
        }
        PublishStatus();
    }
    private void OnKnowledgeChanged(object? sender, EventArgs e) => _rpc.Notify("host/knowledgeChanged", new { });
    private void OnBridgeChanged(object? sender, BridgeStateChangedEventArgs e) => PublishStatus();
    private void PublishStatus() => _rpc.Notify("host/status", new { engineState = State, workspaceRoot = _rpc.Root, supportedTools = Tools.Names, activeSessionId = SessionId });

    private void OnUiMessage(object? sender, UiMessage message)
    {
        if (message.Type == UiMessageTypes.UiReady) { PublishFollow(null); PublishStatus(); }
        if (message.Type == "ui/editorFollow" && message.Payload is { } payload)
        {
            if (payload.Value<bool?>("live") is bool follow) _adapters.Buffers.Follow = follow;
            if (payload.Value<bool?>("bookmarks") is bool bookmarks) _adapters.Buffers.AutoBookmarks = bookmarks;
            PublishFollow(payload.Value<string>("requestId"));
        }
    }
    private void PublishFollow(string? requestId) => _ = _ui.PostAsync(new UiMessage("host/editorFollow", new
    {
        requestId, live = _adapters.Buffers.Follow, bookmarks = _adapters.Buffers.AutoBookmarks,
    }));

    public async Task<object> HandleAsync(string method, JObject args, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        switch (method)
        {
            case "host/uiAttached":
                var attached = args.Value<bool?>("attached") ?? throw JsonRpcException.Invalid("Expected attached.");
                if (attached != _attached)
                {
                    _attached = attached;
                    _ui.SetAttached(attached);
                    if (attached) { _host.AttachUi(_ui); _ = StartEngineAsync(); }
                    else _host.DetachUi(_ui);
                }
                return new { ok = true };
            case "host/projectRelations":
                var owner = _host.ActiveSession;
                return await _adapters.ProjectRelationsAsync(_rpc.Resolve(Required(args, "path")), Required(args, "direction"), token,
                    path =>
                    {
                        if (owner != _host.ActiveSession) throw JsonRpcException.Stale();
                        owner.RequireEditorRead(path, _rpc.Root);
                    });
            case "host/pasteFiles": return await PasteFilesAsync(token);
            case "host/dropFiles": return await DropFilesAsync(args, token);
            case "host/chatArea": return PlaceChat(args);
            case "host/previewFile": return await PreviewFileAsync(args, token);
            case "host/uiMessage":
                foreach (var path in args["chosen"] as JArray ?? []) _rpc.Choose((string)path!);
                return new { accepted = args["message"] is JObject frame && _ui.Receive(frame, SessionId) };
            case "host/event":
                var kind = args.Value<string>("kind") ?? "";
                var payload = args["payload"] as JObject ?? new();
                await _adapters.OnEventAsync(kind, payload, token);
                return new { ok = true };
            case "host/updateSettings":
                var settings = args["settings"] as JObject ?? throw JsonRpcException.Invalid("Expected settings.");
                var restart = _settings.Update(settings);
                ConfigureLive(settings);
                PublishFollow(null);
                if (restart) _ = RestartLaterAsync();
                return new { ok = true, restarted = restart };
            case "host/command":
                try { return await CommandAsync(args.Value<string>("command") ?? "", args["args"] as JObject ?? new(), token); }
                catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or IOException or JsonRpcException or
                    UnauthorizedAccessException or Newtonsoft.Json.JsonException or OverflowException or FormatException)
                { return new { ok = false, error = ex.Message }; }
            default: return await InlineAsync(method, args, token);
        }
    }

    private async Task<object> CommandAsync(string command, JObject args, CancellationToken token)
    {
        var session = _host.ActiveSession;
        var sessionId = session.EditorSessionContext.SessionId;
        if (args["sessionId"] != null && (args["sessionId"] is not JValue { Value: string id } || id != sessionId))
            throw new InvalidOperationException(PompLanguage.Pick("활성 대화가 바뀌었어요.", "The active conversation changed."));
        var draft = new ComposerPrefillPayload { SessionId = sessionId };
        switch (command)
        {
            case "newConversation":
                if (!_attached) _host.AttachUi(_ui);
                _ui.Deliver(new UiMessage(UiMessageTypes.SessionNew, new { requestId = Guid.NewGuid().ToString("N") }));
                break;
            case "copyCodeReference":
            case "insertCodeReference":
            case "addToKnowledge":
                var sourcePath = _rpc.Resolve(Required(args, "filePath"));
                session.RequireEditorRead(sourcePath, _rpc.Root);
                if (command == "addToKnowledge")
                {
                    // Refuses blank or oversized pieces itself.
                    session.OpenKnowledgeDraft(new() { FullPath = sourcePath, StartLine = args.Value<int>("startLine"), EndLine = args.Value<int>("endLine"),
                        Text = args.Value<string>("selectedText") ?? "" });
                    break;
                }
                var reference = new CodeReference
                {
                    Path = _rpc.Guard.ToDisplayPath(sourcePath).Replace('\\', '/'),
                    StartLine = args.Value<int>("startLine"), EndLine = args.Value<int>("endLine"), Text = Required(args, "selectedText"),
                };
                if (!reference.IsValid()) throw new ArgumentException(PompLanguage.Pick("코드 참조가 올바르지 않아요.", "Invalid code reference."));
                if (command == "copyCodeReference") { ReferenceClipboard.Copy(reference); break; }
                draft.CodeReference = reference;
                return new { ok = session.PrefillComposer(draft) };
            case "knowledgeLines":
                var marks = _settings.KnowledgeLineColors ? session.KnowledgeLines(_rpc.Resolve(Required(args, "filePath"))) : [];
                return new { ok = true, marks };
            case "listSendTargets": return new { ok = true, targets = session.ListEditorSendTargets(7) };
            case "promptCatalog":
            case "editorRequest":
            case "requestFiles":
            case "addContextFiles":
            case "addReferences":
                return await WorkCommandAsync(command, args, session, sessionId, token);
            case "insertExplorerPaths":
            case "copyExplorerPaths":
                if (args["paths"] is not JArray { Count: > 0 and <= 500 } files) throw new ArgumentException(PompLanguage.Pick("파일 또는 폴더를 1~500개 선택하세요.", "Choose 1–500 files or folders."));
                var paths = files.Select(p => _rpc.Choose((string)p!)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                if (command == "copyExplorerPaths") { ReferenceClipboard.CopyPaths(paths); break; }
                draft.InlinePaths = paths;
                return new { ok = session.PrefillComposer(draft) };
            case "sinceLastInput": return new { ok = true, milliseconds = MillisecondsSinceLastInput() };
            case "listPermissions": return new { ok = true, keys = _settings.AlwaysAllowedPolicyKeys };
            case "revokePermissions":
                if (args["keys"] is not JArray keys) throw new ArgumentException("Expected permission keys.");
                await _settings.RevokeAsync(keys.Values<string>().OfType<string>().ToHashSet(StringComparer.Ordinal), token);
                break;
            case "restartEngine": await _host.RestartAsync(token); break;
            case "includeEditorContext":
                draft.IncludeEditorContext = true;
                return new { ok = session.PrefillComposer(draft) };
            default: return new { ok = false, error = "Unsupported command: " + command };
        }
        return new { ok = true };
    }

    private static string Required(JObject args, string name) => args[name] is JValue { Value: string { Length: > 0 } value } ? value : throw JsonRpcException.Invalid("Expected " + name + ".");

    public void Dispose()
    {
        lock (_state)
        {
            if (_disposed) return;
            _disposed = true;
            if (_activeBridge != null) _activeBridge.StateChanged -= OnBridgeChanged;
        }
        _lifetime.Cancel();
        _ui.MessageReceived -= OnUiMessage;
        _host.ActiveSessionChanged -= OnSessionChanged;
        if (_knowledgeSession != null) _knowledgeSession.KnowledgeChanged -= OnKnowledgeChanged;
        try { _host.Dispose(); }
        finally
        {
            try { _share.Dispose(); }
            finally { _drops?.Dispose(); _adapters.Dispose(); _owner.Dispose(); _lifetime.Dispose(); }
        }
    }
}
