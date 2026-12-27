using System.Collections.Concurrent;
using System.Text;
using System.Threading.Channels;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Pomp.Json;
using Pomp.Transport;

namespace Pomp.VSCode.Host.Rpc;

internal sealed class JsonRpcServer(Stream input, Stream output) : IJsonRpcPeer, IDisposable
{
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private readonly CancellationTokenSource _stop = new();
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _incoming = new();
    private readonly ConcurrentDictionary<string, TaskCompletionSource<JToken?>> _outgoing = new();
    private readonly Channel<string> _lines = Channel.CreateUnbounded<string>(new() { SingleReader = true });
    private long _sequence;

    public async Task RunAsync(Func<string, JObject, CancellationToken, Task<object?>> handler, CancellationToken token)
    {
        using var registration = token.Register(_stop.Cancel);
        var stopped = _stop.Token;
        var writer = Task.Run(WriteLoopAsync);
        // Windows console reads can block synchronously even through ReadAsync. Do not make process exit depend on one returning.
        var reader = Task.Run(async () =>
        {
            var stream = new NdjsonLineReader(input, maxLineBytes: 64 * 1024 * 1024);
            while (!stopped.IsCancellationRequested)
            {
                var line = await stream.ReadLineAsync(stopped);
                if (line.Kind == NdjsonLineKind.EndOfStream || stopped.IsCancellationRequested) return;
                if (line.Kind != NdjsonLineKind.Line) { Error(null, -32700, "Invalid UTF-8 or oversized frame."); continue; }
                try { Receive(PompJson.ParseObject(line.Text), handler); }
                catch (JsonException) { Error(null, -32700, "Parse error"); }
            }
        });
        try
        {
            var finished = await Task.WhenAny(reader, writer).WaitAsync(stopped);
            await finished;
        }
        catch (OperationCanceledException) when (stopped.IsCancellationRequested) { }
        finally
        {
            _stop.Cancel();
            _lines.Writer.TryComplete();
            // A shutdown reply was queued before the cancellation; flush it unless the parent went away.
            if (!token.IsCancellationRequested) await writer.WaitAsync(TimeSpan.FromSeconds(3));
        }
    }

    private async Task WriteLoopAsync()
    {
        await using var writer = new StreamWriter(output, Utf8, leaveOpen: true) { NewLine = "\n" };
        await foreach (var line in _lines.Reader.ReadAllAsync())
        {
            await writer.WriteLineAsync(line);
            await writer.FlushAsync();
        }
    }

    private void Send(object frame) => _lines.Writer.TryWrite(PompJson.Serialize(frame));
    public void Notify(string method, object parameters) => Send(new { jsonrpc = "2.0", method, @params = parameters });
    private void Error(JToken? id, int code, string message) => Send(new { jsonrpc = "2.0", id = id ?? JValue.CreateNull(), error = new { code, message } });

    public async Task<JToken?> CallAsync(string method, JObject parameters, CancellationToken token, TimeSpan? timeout = null)
    {
        using var request = CancellationTokenSource.CreateLinkedTokenSource(token, _stop.Token);
        request.CancelAfter(timeout ?? TimeSpan.FromSeconds(30));
        request.Token.ThrowIfCancellationRequested();
        var id = "host:" + Interlocked.Increment(ref _sequence);
        var reply = new TaskCompletionSource<JToken?>(TaskCreationOptions.RunContinuationsAsynchronously);
        _outgoing[id] = reply;
        try
        {
            Send(new { jsonrpc = "2.0", method, id, @params = parameters });
            return await reply.Task.WaitAsync(request.Token);
        }
        catch (OperationCanceledException)
        {
            Notify("$/cancelRequest", new { id });
            if (!token.IsCancellationRequested && !_stop.IsCancellationRequested) throw new TimeoutException(method + " timed out.");
            throw;
        }
        finally { _outgoing.TryRemove(id, out _); }
    }

    private void Receive(JObject frame, Func<string, JObject, CancellationToken, Task<object?>> handler)
    {
        var id = frame["id"];
        if (frame["jsonrpc"] is not JValue { Value: "2.0" } || id != null && id.Type is not (JTokenType.String or JTokenType.Integer))
        {
            Error(null, -32600, "Invalid request");
            return;
        }
        if (frame["method"] == null && (frame.ContainsKey("result") || frame.ContainsKey("error")))
        {
            if (id?.Type == JTokenType.String && _outgoing.TryGetValue((string)id!, out var pending))
            {
                if (frame["error"] is JObject error)
                {
                    var code = int.TryParse(error["code"]?.ToString(), out var parsed) ? parsed : -32603;
                    pending.TrySetException(new JsonRpcException(code, error["message"]?.ToString() ?? "Reverse RPC failed."));
                }
                else if (frame.ContainsKey("result")) pending.TrySetResult(frame["result"]);
                else pending.TrySetException(new JsonRpcException(-32603, "Malformed reverse RPC response."));
            }
            return;
        }
        if (frame["method"]?.Type != JTokenType.String || frame["params"] != null && frame["params"] is not JObject)
        {
            Error(id, -32600, "Expected a method and object params.");
            return;
        }
        var method = (string)frame["method"]!;
        var args = frame["params"] as JObject ?? new JObject();
        if (method == "$/cancelRequest")
        {
            if (args["id"] is { } cancel && _incoming.TryGetValue(cancel.ToString(Formatting.None), out var cts))
            {
                try { cts.Cancel(); }
                catch (ObjectDisposedException) { /* The response won the race. */ }
            }
            return;
        }
        // Never await the handler here: its own reply can depend on the next frame from this same stream.
        _ = DispatchAsync(id, method, args, handler);
    }

    private async Task DispatchAsync(JToken? id, string method, JObject args, Func<string, JObject, CancellationToken, Task<object?>> handler)
    {
        using var request = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
        request.CancelAfter(TimeSpan.FromMinutes(10));
        var key = id?.ToString(Formatting.None);
        if (key != null && !_incoming.TryAdd(key, request))
        {
            Error(id, -32600, "Duplicate request id.");
            return;
        }
        try
        {
            var result = await handler(method, args, request.Token);
            if (id != null) Send(new { jsonrpc = "2.0", id, result = result ?? JValue.CreateNull() });
            if (method == "host/shutdown") _stop.Cancel();
        }
        catch (Exception ex)
        {
            var code = ex switch
            {
                OperationCanceledException => -32800, JsonRpcException rpc => rpc.Code,
                JsonException or ArgumentException or FormatException or OverflowException => -32602, _ => -32603,
            };
            if (id != null) Error(id, code, ex.Message);
            else if (ex is not OperationCanceledException) Console.Error.WriteLine($"{method}: {ex.Message}");
        }
        finally { if (key != null) _incoming.TryRemove(key, out _); }
    }

    public void Dispose()
    {
        _stop.Cancel();
        _stop.Dispose();
    }
}
