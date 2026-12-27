using Newtonsoft.Json.Linq;
using Pomp.Hosting;
using Pomp.Json;
using Pomp.Ui;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Hosting;

internal sealed class JsonRpcUiChannel(WorkspaceRpc rpc, HostEditorFiles? editorFiles = null) : IUiReplayChannel
{
    private static readonly HashSet<string> Allowed = new(StringComparer.Ordinal)
    {
        "ui/ready", "ui/log", "ui/editorFollow", "composer/predict", "feedback/image", "feedback/command",
        "workspace/problems", "workspace/codeReview", "workspace/goal", "workspace/interactive", "workspace/terminal",
        "workspace/hooks", "workspace/background", "workspace/isolation", "workspace/index", "workspace/trust",
        "workspace/agentPlan", "workspace/agentPlanPage", "workspace/agentPlanEdit", "workspace/agentPlanAction",
        "workspace/countDraftTokens", "workspace/findFiles", "workspace/countBasketTokens", "workspace/pickFiles",
        "chat/send", "chat/stop", "chat/relayApproval", "chat/steer", "chat/questions", "chat/messageAction", "chat/loadOlder",
        "chat/queue", "btw/ask", "btw/cancel", "conversation/tab", "session/history", "session/new", "session/recover",
        "session/fast", "session/mode", "bridge/restart", "log/open", "settings/open", "setup/command", "permission/respond",
        "permission/mode", "dialog/respond", "agents/command", "agents/history", "advisors/command", "computer/set", "dictation/set",
        "knowledge/command", "agentHooks/command", "tools/command", "skills/command", "mcp/command", "catalog/command",
        "rules/command", "hooks/command", "remote/command", "preview/open",
    };

    private readonly object _gate = new();
    private volatile bool _ready;
    private bool _attached;
    private readonly List<UiMessage> _pending = new();
    public bool IsReady => _ready;
    public event EventHandler<UiMessage>? MessageReceived;

    public void SetAttached(bool attached)
    {
        lock (_gate)
        {
            if (_attached == attached) return;
            _attached = attached;
            _ready = false;
            _pending.Clear();
        }
    }

    public bool Receive(JObject frame, string? sessionId = null)
    {
        if (frame["type"] is not JValue { Value: string type } || !Allowed.Contains(type) ||
            frame["id"] is not (null or JValue { Value: string { Length: <= 512 } }) ||
            frame["payload"] is not (null or JObject) || frame.ToString(Newtonsoft.Json.Formatting.None).Length > 4_000_000) return false;
        var payload = frame["payload"] as JObject;
        try
        {
            if (payload?["root"] is JValue { Value: string root }) { if (root.Length != 0) rpc.CheckRoot(root); }
            else if (payload?["root"] != null) return false;
            if (type == "advisors/command" && payload?["action"] is JValue { Value: "open" } && payload["scope"] is JValue { Value: "user" })
            {
                if (payload["path"] is not JValue { Value: string advisor } || editorFiles?.IsUserAdvisor(advisor) != true) return false;
            }
            else if (type == "preview/open" || payload?["path"] != null) rpc.Resolve(payload?.Value<string>("path") ?? "");
            if (type is "chat/send" or "chat/steer")
            {
                if (payload?["sessionId"] is not JValue { Value: string { Length: > 0 and <= 512 } owner } || owner != sessionId ||
                    payload["clientMessageId"] is not JValue { Value: string { Length: > 0 and <= 512 } } ||
                    payload["readOnly"] is not (null or JValue { Type: JTokenType.Boolean }) ||
                    payload["editorSnapshot"] != null && (payload["editorSnapshot"] is not JValue { Value: string { Length: <= 200000 } } ||
                        payload["requestFiles"] != null || payload["includeEditorContext"] is not JValue { Value: true })) return false;
            }
            if (payload?["requestFiles"] != null)
            {
                if (payload["requestFiles"] is not JArray { Count: > 0 and <= 500 } files) return false;
                foreach (var file in PompSession.ParseWorkTargets(files))
                {
                    if (file.Range is { Fingerprint: null }) return false;
                    if (file.Range == null && file.ProjectPath == null && rpc.IsChosen(file.Path)) continue;
                    rpc.Resolve(file.Path);
                    if (file.ProjectPath != null) rpc.Resolve(file.ProjectPath);
                }
            }
        }
        catch (Exception ex) when (ex is JsonRpcException or ArgumentException or InvalidOperationException or IOException or
            UnauthorizedAccessException or OverflowException or FormatException or Newtonsoft.Json.JsonException) { return false; }
        var message = PompJson.ToObject<UiMessage>(frame)!;
        lock (_gate)
        {
            if (!_attached || !_ready && type != UiMessageTypes.UiReady) return false;
            if (type == UiMessageTypes.UiReady)
            {
                _ready = true;
                foreach (var queued in _pending) rpc.Notify("ui/postMessage", new { message = queued });
                _pending.Clear();
            }
        }
        Deliver(message);
        return true;
    }

    public void Deliver(UiMessage message) => MessageReceived?.Invoke(this, message);

    public Task PostAsync(UiMessage message, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        lock (_gate)
        {
            if (_ready) rpc.Notify("ui/postMessage", new { message });
            else if (_attached) _pending.Add(message);
        }
        return Task.CompletedTask;
    }

    public Task PostReplayAsync(IReadOnlyList<UiMessage> frames, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        lock (_gate)
        {
            if (_ready) rpc.Notify("ui/postReplay", new { frames });
            else if (_attached) _pending.AddRange(frames);
        }
        return Task.CompletedTask;
    }
}
