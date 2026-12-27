using Newtonsoft.Json.Linq;
using Pomp.Json;
using Pomp.Tools;

namespace Pomp.VSCode.Host.Rpc;

internal sealed class JsonRpcException(int code, string message) : Exception(message)
{
    public int Code { get; } = code;
    public static JsonRpcException Invalid(string message) => new(-32602, message);
    public static JsonRpcException Stale() => new(-32001, "The workspace generation has changed.");
}

internal interface IJsonRpcPeer
{
    Task<JToken?> CallAsync(string method, JObject parameters, CancellationToken token, TimeSpan? timeout = null);
    void Notify(string method, object parameters);
}

// A scope is immutable: even already queued editor operations can only address their original generation.
internal sealed class WorkspaceRpc(IJsonRpcPeer peer, string root, long generation, CancellationToken lifetime)
{
    public PathGuard Guard { get; } = new(root);
    public string Root => Guard.Root;
    public long Generation => generation;
    public CancellationToken Lifetime => lifetime;
    public string Resolve(string path)
    {
        lifetime.ThrowIfCancellationRequested();
        return Guard.Resolve(path);
    }

    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, byte> _chosen = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>A whole file or folder that the user chose in VS Code. Unlike anything an agent or the page names, it may be outside the root.</summary>
    public string Choose(string path)
    {
        lifetime.ThrowIfCancellationRequested();
        if (Guard.TryResolve(path, out var inside, out _)) return inside;
        if (!Path.IsPathFullyQualified(path) || path.StartsWith(@"\\", StringComparison.Ordinal)) throw JsonRpcException.Invalid("Expected a fully qualified local path.");
        var full = Path.GetFullPath(path);
        _chosen.TryAdd(full, 0);
        return full;
    }

    public bool IsChosen(string path) => Path.IsPathFullyQualified(path) && _chosen.ContainsKey(Path.GetFullPath(path));

    public void CheckRoot(string? path)
    {
        lifetime.ThrowIfCancellationRequested();
        if (path == null || !StringComparer.OrdinalIgnoreCase.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)), Root))
            throw JsonRpcException.Stale();
    }

    private JObject Scoped(object parameters)
    {
        var body = PompJson.ToJObject(parameters);
        body["rootGeneration"] = generation;
        return body;
    }

    public async Task<T?> ReadAsync<T>(string method, object parameters, CancellationToken token, TimeSpan? timeout = null) where T : class
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, lifetime);
        linked.Token.ThrowIfCancellationRequested();
        var result = await peer.CallAsync("vscode/" + method, Scoped(parameters), linked.Token, timeout);
        linked.Token.ThrowIfCancellationRequested();
        return PompJson.ToObject<T>(result);
    }

    public async Task<T> CallAsync<T>(string method, object parameters, CancellationToken token, TimeSpan? timeout = null) where T : class =>
        await ReadAsync<T>(method, parameters, token, timeout) ?? throw new InvalidDataException($"Missing response for vscode/{method}.");

    public void Notify(string method, object parameters)
    {
        if (!lifetime.IsCancellationRequested) peer.Notify(method, Scoped(parameters));
    }
}
