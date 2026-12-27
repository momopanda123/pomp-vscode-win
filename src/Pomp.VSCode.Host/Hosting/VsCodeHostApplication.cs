using System.Diagnostics;
using Newtonsoft.Json.Linq;
using Pomp.Diagnostics;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Hosting;

internal sealed class VsCodeHostApplication(IJsonRpcPeer peer) : IDisposable
{
    private readonly Stopwatch _uptime = Stopwatch.StartNew();
    private readonly VsCodeLogger _logger = new(peer);
    private readonly SemaphoreSlim _transition = new(1, 1);
    private readonly object _gate = new();
    private readonly CancellationTokenSource _stop = new();
    private readonly HashSet<string> _capabilities = new(StringComparer.Ordinal);
    private HostPaths? _paths;
    private JObject _settings = new();
    private readonly ComposerIme _composerIme = new();
    private ClipboardSnapshot? _clipboard;
    private WorkspaceSession? _session;
    private long _generation = -1;
    private bool _trusted;
    private string? _root;
    private string? _warning;
    private bool _held;
    private bool _disposed;
    private string State => _session?.State ?? (!_trusted ? "untrusted" : _root == null ? "noWorkspace" : _warning != null ? "locked" : "stopped");

    public async Task<object?> HandleAsync(string method, JObject args, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        switch (method)
        {
            case "host/shutdown":
                var interrupted = _session?.WorkAtRisk == true;
                Dispose();
                return new { ok = true, interrupted };
            case "host/ping":
                using (var process = Process.GetCurrentProcess())
                    return new { echo = args.Value<string>("echo"), pid = Environment.ProcessId, uptimeMs = _uptime.ElapsedMilliseconds,
                        workingSetBytes = process.WorkingSet64, engineState = State };
            case "host/initialize":
            case "host/setWorkspace":
                return await ActivateAsync(method == "host/initialize", args, token);
            case "host/engineVersion":
                var directory = _paths?.DataDirectory ?? throw new JsonRpcException(-32002, "Initialize the host first.");
                return await OmpInspector.InspectAsync(_settings.Value<string>("ompExecutablePath"), _root, directory, _logger, token);
            case "host/composerIme":
                var action = args.Value<string>("action");
                if (!ComposerIme.IsAction(action) || args["processId"]?.Type != JTokenType.Integer) throw JsonRpcException.Invalid("Expected an IME action and processId.");
                _composerIme.Observe(action!, args.Value<int>("processId"));
                return new { ok = true };
            case "host/clipboard":
                switch (args.Value<string>("action"))
                {
                    case "save": _clipboard = ClipboardSnapshot.Take(); break;
                    case "restore": Interlocked.Exchange(ref _clipboard, null)?.Restore(); break;
                    default: throw JsonRpcException.Invalid("Expected save or restore.");
                }
                return new { ok = true };
            case "host/editorPointer":
                if (args["processId"]?.Type != JTokenType.Integer) throw JsonRpcException.Invalid("Expected processId.");
                return await EditorPointer.ReadAsync(args.Value<int>("processId"), token);
            case "host/focusInput":
                if (args["processId"]?.Type != JTokenType.Integer) throw JsonRpcException.Invalid("Expected processId.");
                return FocusInput.Read(args.Value<int>("processId"));
            case "host/pasteFiles": case "host/dropFiles": case "host/chatArea": case "host/previewFile":
            case "host/uiAttached": case "host/uiMessage": case "host/event": case "host/updateSettings":
            case "host/projectRelations":
            case "host/command": case "host/inlineComplete": case "host/inlineCaption": case "host/declarations":
                break;
            default: throw new JsonRpcException(-32601, "Unknown host method: " + method);
        }
        WorkspaceSession current;
        lock (_gate)
        {
            if (Generation(args) != _generation) throw JsonRpcException.Stale();
            if (_session == null)
            {
                if (method == "host/uiMessage") return new { accepted = false };
                throw new JsonRpcException(-32002, !_trusted ? "Workspace Trust is required." : _warning ?? "Select a workspace folder.");
            }
            current = _session;
        }
        using var request = CancellationTokenSource.CreateLinkedTokenSource(token, current.Lifetime);
        var result = await current.HandleAsync(method, args, request.Token);
        request.Token.ThrowIfCancellationRequested();
        if (method == "host/updateSettings")
        {
            lock (_gate) if (ReferenceEquals(_session, current)) _settings = (JObject)args["settings"]!;
        }
        return result;
    }

    private static long Generation(JObject args) => args["rootGeneration"]?.Type == JTokenType.Integer && args.Value<long>("rootGeneration") is >= 0 and var generation
        ? generation : throw JsonRpcException.Invalid("Expected a nonnegative rootGeneration.");

    private static string DirectoryArgument(JObject args, string key)
    {
        if (args[key] is not JValue { Value: string value } || !Path.IsPathFullyQualified(value) || value.StartsWith(@"\\", StringComparison.Ordinal))
            throw JsonRpcException.Invalid($"{key} must be a fully qualified local path.");
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(value));
    }

    private async Task<object> ActivateAsync(bool initialize, JObject args, CancellationToken token)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _stop.Token);
        await _transition.WaitAsync(linked.Token);
        try
        {
            if (initialize != (_paths == null)) throw new JsonRpcException(-32002, initialize ? "Already initialized." : "Initialize the host first.");
            var generation = Generation(args);
            if (generation <= _generation) throw JsonRpcException.Stale();
            var trusted = args["isTrusted"] is JValue { Value: true };
            var root = args["workspaceRoot"]?.Type is null or JTokenType.Null ? null : DirectoryArgument(args, "workspaceRoot");
            if (root != null && args["workspaceRoots"] is JArray roots && !roots.Values<string>().Any(r => r != null && Path.IsPathFullyQualified(r) &&
                    StringComparer.OrdinalIgnoreCase.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(r)), root)))
                throw JsonRpcException.Invalid("The selected root is not a workspace folder.");
            if (initialize)
            {
                if (args.Value<int?>("protocolVersion") != 1) throw JsonRpcException.Invalid("Expected POMP protocol version 1.");
                _paths = new(DirectoryArgument(args, "extensionDirectory"), DirectoryArgument(args, "dataDirectory"),
                    DirectoryArgument(args, "profileDirectory"), args.Value<string>("vscodeVersion") ?? "", args.Value<int?>("windowProcessId") ?? 0);
                _settings = args["settings"] as JObject ?? new JObject();
                if (args["capabilities"] is JArray capabilities) _capabilities.UnionWith(capabilities.Values<string>().OfType<string>());
            }
            CloseWorkspace();
            _trusted = trusted;
            _generation = generation;
            _root = root;
            _warning = null;
            _held = false;
            if (trusted && root != null)
            {
                if (!Directory.Exists(root)) throw JsonRpcException.Invalid("Workspace folder does not exist.");
                var owner = WorkspaceLock.TryAcquire(root, out _warning, out _held);
                if (owner != null)
                {
                    WorkspaceSession? next = null;
                    try
                    {
                        next = await Task.Run(() => new WorkspaceSession(peer, root, generation, _paths!, _settings, _capabilities, owner, _logger), linked.Token);
                        lock (_gate)
                        {
                            linked.Token.ThrowIfCancellationRequested();
                            ObjectDisposedException.ThrowIf(_disposed, this);
                            _session = next;
                        }
                    }
                    catch
                    {
                        if (next == null) owner.Dispose(); else next.Dispose();
                        throw;
                    }
                    next.Start();
                }
                else _logger.Warn(_warning!);
            }
            var supportedTools = _session?.Tools.Names ?? Array.Empty<string>();
            bool acquired = _session != null;
            if (!acquired) peer.Notify("host/status", new { engineState = State, workspaceRoot = root, rootGeneration = generation, supportedTools });
            if (!initialize) return new { ok = acquired || root == null || !trusted, rootGeneration = generation, engineState = State,
                singleWriterLockAcquired = acquired, lockHeld = _held, lockWarning = _warning };
            return new
            {
                protocolVersion = 1, hostVersion = typeof(VsCodeHostApplication).Assembly.GetName().Version!.ToString(3), pid = Environment.ProcessId,
                supportedTools, capabilities = _session?.Capabilities ?? [], singleWriterLockAcquired = acquired, lockHeld = _held, lockWarning = _warning,
            };
        }
        finally { _transition.Release(); }
    }

    private void CloseWorkspace()
    {
        WorkspaceSession? previous;
        lock (_gate) { previous = _session; _session = null; }
        previous?.Dispose();
    }

    public void Dispose()
    {
        lock (_gate) { if (_disposed) return; _disposed = true; }
        _stop.Cancel();
        CloseWorkspace();
        _stop.Dispose();
    }
}
