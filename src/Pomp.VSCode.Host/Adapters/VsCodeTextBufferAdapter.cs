using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Diagnostics;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Json;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

internal sealed class VsCodeTextBufferAdapter(WorkspaceRpc rpc, IPompLogger logger, Func<string> activeSession) : ITextDiskEditAdapter
{
    private const int MaxCharacters = 16 * 1024 * 1024;
    private readonly object _gate = new();
    private readonly Dictionary<string, Snapshot> _observed = new(StringComparer.OrdinalIgnoreCase);
    private readonly AsyncLocal<Approval?> _approval = new();
    private readonly Dictionary<(Guid, string), EditOwner> _diskOwners = new();
    private int _cachedCharacters;
    public bool Follow { get; set; }
    public bool AutoBookmarks { get; set; }
    /// <summary>The extension keeps the marks. Without Live and bookmarks nothing is recorded.</summary>
    public bool TracksDiskEdits => Follow || AutoBookmarks;
    private readonly record struct EditOwner(string SessionId, string TaskId, string Title);
    private EditOwner Owner => EditorSessionScope.Current is { } scope ? new(scope.SessionId, scope.TaskId, scope.SessionTitle) : new(activeSession(), "", "");
    private static string Key(string path, string hash) => path + "|" + hash;
    internal sealed record Identity(string Uri, int Version, long Generation, string? DocumentId, long? EditorEpoch);
    internal sealed record Snapshot(Identity Document, string Text);

    private static readonly HashSet<string> AgentFiles = new(StringComparer.OrdinalIgnoreCase)
    {
        "AGENTS.md", "AGENT.md", "CLAUDE.md", "CLAUDE.local.md", "GEMINI.md", ".cursorrules", ".windsurfrules", ".clinerules",
    };

    private bool Tracks(EditOwner owner, string path)
    {
        if (!TracksDiskEdits) return false;
        if (string.IsNullOrEmpty(owner.SessionId))
        {
            logger.Warn("Live edit provenance unavailable: no active conversation.");
            return false;
        }
        // The RPC already resolved the file inside this workspace. Ignore tool directories and agent instructions.
        if (AgentFiles.Contains(Path.GetFileName(path))) return false;
        var directory = Path.GetDirectoryName(Path.GetRelativePath(rpc.Root, path));
        return string.IsNullOrEmpty(directory) || !(directory.StartsWith('.') || directory.Contains(Path.DirectorySeparatorChar + "."));
    }

    // edit_buffer_hashline reads once while preparing the preview and again AFTER approval. A re-read,
    // even by a different session, must never silently upgrade that preview's original document version.
    internal sealed class Approval
    {
        public Dictionary<string, Snapshot> Snapshots { get; } = new(StringComparer.OrdinalIgnoreCase);
        public bool Frozen { get; set; }
    }
    public async Task<T> WithApprovalAsync<T>(Approval approval, Func<Task<T>> operation)
    {
        var previous = _approval.Value;
        _approval.Value = approval;
        try { return await operation(); }
        finally { _approval.Value = previous; }
    }

    // Inline revalidation must not add a snapshot to the line-edit approval cache.
    internal async Task<(BufferSnapshot Buffer, Identity Document)?> ReadSnapshotAsync(string path, CancellationToken token)
    {
        path = rpc.Resolve(path);
        var row = await rpc.ReadAsync<JObject>("buffers.read", new { path }, token);
        if (row == null) return null;
        var snapshot = PompJson.ToObject<BufferSnapshot>(row)!;
        var uri = row.Value<string>("uri");
        if (!StringComparer.OrdinalIgnoreCase.Equals(rpc.Resolve(snapshot.Path), path) || string.IsNullOrWhiteSpace(uri) ||
            !MatchesUri(uri, path) ||
            row.Value<int?>("documentVersion") is not int version || version < 1 || row.Value<long?>("rootGeneration") is long generation && generation != rpc.Generation ||
            snapshot.ContentHash != ContentHash.Compute(snapshot.Text))
            throw new InvalidDataException("The VS Code snapshot does not match the requested document, workspace or content hash.");
        snapshot.Path = path;
        return (snapshot, new Identity(uri, version, rpc.Generation, row.Value<string>("documentId"), row.Value<long?>("editorEpoch")));
    }

    public async Task<BufferSnapshot?> ReadAsync(string path, CancellationToken token)
    {
        if (await ReadSnapshotAsync(path, token) is not { } read) return null;
        var snapshot = read.Buffer;
        var key = Key(snapshot.Path, snapshot.ContentHash);
        var state = new Snapshot(read.Document, snapshot.Text);
        if (_approval.Value is { } approval)
        {
            if (approval.Frozen && (!approval.Snapshots.TryGetValue(key, out var pinned) || pinned.Document != state.Document))
                throw new InvalidOperationException("The document changed after approval. Read the buffer and request approval again.");
            approval.Snapshots.TryAdd(key, state);
        }
        lock (_gate)
        {
            if (!_observed.ContainsKey(key) && state.Text.Length <= MaxCharacters)
            {
                while (_observed.Count >= 256 || _cachedCharacters + state.Text.Length > MaxCharacters)
                {
                    var oldest = _observed.First();
                    _observed.Remove(oldest.Key);
                    _cachedCharacters -= oldest.Value.Text.Length;
                }
                _observed.Add(key, state);
                _cachedCharacters += state.Text.Length;
            }
        }
        return snapshot;
    }

    public async Task<BufferEditResult> ApplyEditsAsync(BufferEditRequest request, CancellationToken token)
    {
        var path = rpc.Resolve(request.Path);
        if (request.ExpectedWorkspaceRoot != null && !StringComparer.OrdinalIgnoreCase.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(request.ExpectedWorkspaceRoot)), rpc.Root))
            return Stale("Workspace changed.");
        var key = Key(path, request.ExpectedContentHash);
        Snapshot? snapshot;
        lock (_gate)
        {
            if (_observed.Remove(key, out snapshot)) _cachedCharacters -= snapshot.Text.Length;
        }
        if (_approval.Value is { } approval) approval.Snapshots.TryGetValue(key, out snapshot);
        if (snapshot == null || snapshot.Document.Generation != rpc.Generation) return Stale("The approved snapshot expired. Read the file again.");
        var owner = Owner;
        // Before the edit, so that the extension knows whose change the document reports.
        if (request.Edits.Count > 0 && Tracks(owner, path))
            rpc.Notify("host/liveEdit", new { owner.SessionId, owner.TaskId, owner.Title, path, beforeHash = request.ExpectedContentHash, request.Edits });
        return await rpc.CallAsync<BufferEditResult>("buffers.applyEdits", new
        {
            path, snapshot.Document.Uri, expectedDocumentVersion = snapshot.Document.Version, expectedRootGeneration = snapshot.Document.Generation,
            expectedDocumentId = snapshot.Document.DocumentId, expectedEditorEpoch = snapshot.Document.EditorEpoch,
            request.ExpectedContentHash, request.ExpectedResultContentHash, expectedWorkspaceRoot = rpc.Root, request.Edits, request.UndoDescription,
        }, token);
    }

    private static bool MatchesUri(string uri, string path)
    {
        if (!Uri.TryCreate(uri, UriKind.Absolute, out var address) || !address.IsFile || address.Host.Length != 0) return false;
        // VS Code percent-encodes the drive separator (file:///c%3A/...), unlike System.Uri.AbsoluteUri.
        var local = Uri.UnescapeDataString(address.AbsolutePath);
        if (OperatingSystem.IsWindows() && local is ['/', _, ':', ..]) local = local[1..];
        return Path.IsPathFullyQualified(local) && StringComparer.OrdinalIgnoreCase.Equals(Path.GetFullPath(local), path);
    }

    private static BufferEditResult Stale(string error) => new() { Stale = true, Error = error };

    // VS Code owns file watching. We record attribution, never suppress reloads or restore bytes on disk.
    public Task HoldDiskEditAsync(Guid editId, IReadOnlyList<string> paths, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var owner = Owner;
        lock (_gate) foreach (var path in paths) _diskOwners[(editId, rpc.Resolve(path))] = owner;
        return Task.CompletedTask;
    }

    private EditOwner Release(Guid editId, string path)
    {
        lock (_gate) if (_diskOwners.Remove((editId, path), out var owner)) return owner;
        return Owner;
    }

    public async Task ShowDiskEditAsync(Guid editId, string path, byte[]? before, byte[]? afterHash, CancellationToken token)
    {
        path = rpc.Resolve(path);
        var owner = Release(editId, path);
        if (afterHash == null || before?.Length > MaxCharacters || !File.Exists(path) || new FileInfo(path).Length > MaxCharacters) return;
        var bytes = await File.ReadAllBytesAsync(path, token);
        if (!SHA256.HashData(bytes).AsSpan().SequenceEqual(afterHash)) return;
        RecordDisk(owner, path, before == null ? "" : Decode(before), Decode(bytes), token);
    }

    private static string Decode(byte[] bytes)
    {
        string Read(Encoding encoding)
        {
            using var reader = new StreamReader(new MemoryStream(bytes, writable: false), encoding);
            return reader.ReadToEnd();
        }
        try { return Read(new UTF8Encoding(false, true)); }
        catch (DecoderFallbackException) { return Read(CodePagesEncodingProvider.Instance.GetEncoding(0) ?? Encoding.Latin1); } // The system ANSI code page.
    }

    public async Task ShowTextDiskEditAsync(Guid editId, string path, string? before, string? after, CancellationToken token)
    {
        path = rpc.Resolve(path);
        var owner = Release(editId, path);
        if (after == null || !File.Exists(path) || new FileInfo(path).Length > MaxCharacters ||
            Decode(await File.ReadAllBytesAsync(path, token)) != after.TrimStart('\uFEFF')) return;
        RecordDisk(owner, path, before?.TrimStart('\uFEFF') ?? "", after.TrimStart('\uFEFF'), token);
    }

    /// <summary>One changed block. Offsets and text count each line break as one character: the editor chooses the breaks of its document.</summary>
    private sealed record Hunk(int Start, int Line, string Before, string After);

    private void RecordDisk(EditOwner owner, string path, string before, string after, CancellationToken token)
    {
        if (!Tracks(owner, path) || after.Contains('\0') || before.Contains('\0')) return;
        before = before.Replace("\r\n", "\n").Replace('\r', '\n');
        after = after.Replace("\r\n", "\n").Replace('\r', '\n');
        if (before == after) return;
        var hunks = new List<Hunk>();
        int start = 0, end = 0, line = 0, counted = 0;
        var text = new StringBuilder();
        void Add()
        {
            if (start == end && text.Length == 0) return;
            line += before.AsSpan(counted, start - counted).Count('\n');
            counted = start;
            hunks.Add(new(start, line, before[start..end], text.ToString()));
        }
        // The diff pairs line by line; touching pairs are one change.
        foreach (var hunk in LineDiff.Create(before, after, token).Hunks)
        {
            if (hunk.Start > end)
            {
                Add();
                text.Clear();
                start = hunk.Start;
            }
            end = hunk.Start + hunk.Length;
            text.Append(hunk.After);
        }
        Add();
        rpc.Notify("host/liveEdit", new
        {
            owner.SessionId, owner.TaskId, owner.Title, path, beforeHash = ContentHash.Compute(before), afterHash = ContentHash.Compute(after), hunks,
        });
    }
}
