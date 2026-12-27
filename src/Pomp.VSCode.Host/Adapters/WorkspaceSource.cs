using System.Text;
using System.Text.RegularExpressions;
using Pomp.Adapters;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Tools;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

internal sealed class WorkspaceSource(WorkspaceRpc rpc, IVsAdapterFactory adapters) : IObservableCodeWorkspaceSource, ICodeReviewSource, IDisposable
{
    private static readonly Encoding Utf8 = new UTF8Encoding(false, true);
    private static readonly Regex Excluded = new(
        @"(?:^|/)(?:\.git|\.hg|\.svn|\.pomp|\.agents|\.vs|\.vscode|\.idea|node_modules|bin|obj|\.venv|__pycache__|\.ssh|\.aws|\.gnupg|\.env(?:\.[^/]*)?)(?:/|$)" +
        @"|(?:^|/)(?:\.envrc|\.npmrc|\.pypirc|\.?netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|\.?credentials(?:\..+)?|secrets?(?:\..+)?|[^/]*\.(?:pem|key|pfx|p12|jks|keystore|env))$",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase | RegexOptions.NonBacktracking);
    private sealed record Source(string Path, string LanguageId, bool Open);
    private sealed record Catalog(Source[] Files, bool Limited);

    public event EventHandler? Changed;
    public void Invalidate() => Changed?.Invoke(this, EventArgs.Empty);
    public void Dispose() => Changed = null;

    private async Task<(Dictionary<string, Source> Files, bool Limited)> ListAsync(string? target, CancellationToken token)
    {
        var catalog = await rpc.CallAsync<Catalog>("languages.sources", new { path = target }, token);
        var files = new Dictionary<string, Source>(StringComparer.OrdinalIgnoreCase);
        foreach (var source in catalog.Files.Take(5000))
        {
            token.ThrowIfCancellationRequested();
            if (source.LanguageId is null or "plaintext" or { Length: > 128 } || source.LanguageId.Any(char.IsControl) ||
                !rpc.Guard.TryResolve(source.Path, out var path, out _) || path.Length > 4096 ||
                target != null && !StringComparer.OrdinalIgnoreCase.Equals(target, path) || Excluded.IsMatch(rpc.Guard.ToDisplayPath(path))) continue;
            // Preserve the built-in lexical scanners without requiring a language pack. An unknown extensionless
            // file is only admitted after checking for a shebang; unknown registered modes need no scanner.
            if (source.LanguageId.Length == 0 && Path.HasExtension(path) && !SourceDeclarations.SupportsPath(path) &&
                Path.GetExtension(path).ToLowerInvariant() is not (".vb" or ".vue" or ".svelte" or ".html" or ".css")) continue;
            files.TryAdd(path, source);
        }
        return (files, catalog.Limited || catalog.Files.Length > 5000 || target != null && files.Count == 0);
    }

    private async Task<BufferSnapshot?> ReadAsync(string path, Source source, CancellationToken token)
    {
        rpc.Lifetime.ThrowIfCancellationRequested();
        if (!rpc.Guard.TryResolve(path, out _, out _)) return null;
        try
        {
            BufferSnapshot? snapshot;
            if (source.Open) snapshot = await adapters.TextBuffers.ReadAsync(path, token);
            else
            {
                // Reading a closed file via VS Code would open it and schedule another capture.
                using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, 4096, FileOptions.Asynchronous | FileOptions.SequentialScan);
                if (stream.Length > 1024 * 1024) return null;
                using var reader = new StreamReader(stream, Utf8);
                snapshot = new() { Path = path, LanguageId = source.LanguageId, Text = await reader.ReadToEndAsync(token) };
            }
            rpc.Lifetime.ThrowIfCancellationRequested();
            if (snapshot == null || snapshot.Text.Length > 500000 || snapshot.Text.AsSpan().IndexOfAnyInRange('\0', '\b') >= 0 ||
                snapshot.Text.AsSpan().IndexOfAnyInRange('\u000e', '\u001f') >= 0) return null;
            if (snapshot.LanguageId is null or "plaintext") snapshot.LanguageId = source.LanguageId;
            if (snapshot.LanguageId.Length == 0 && !Path.HasExtension(path) && !SourceDeclarations.SupportsPath(path) &&
                !snapshot.Text.StartsWith("#!", StringComparison.Ordinal)) return null;
            if (!source.Open) snapshot.ContentHash = ContentHash.Compute(snapshot.Text);
            return snapshot;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or DecoderFallbackException || ex is JsonRpcException { Code: -32603 })
        {
            return null;
        }
    }

    public async Task<CodeIndexSnapshot> CaptureAsync(string root, CancellationToken token)
    {
        rpc.CheckRoot(root);
        var (files, limited) = await ListAsync(null, token);
        var chunks = new List<CodeChunk>();
        var identity = new StringBuilder(root);
        var notices = new List<string>();
        int total = 0, skipped = 0, attempts = 0;
        foreach (var (path, source) in files)
        {
            token.ThrowIfCancellationRequested();
            if (++attempts > 1000 || total >= 8000000 || chunks.Count >= 20000) { limited = true; break; }
            var snapshot = await ReadAsync(path, source, token);
            if (snapshot == null) { skipped++; continue; }
            if (snapshot.Text.Length > 8000000 - total) { limited = true; break; }
            total += snapshot.Text.Length;
            var display = rpc.Guard.ToDisplayPath(path);
            var language = snapshot.LanguageId ?? source.LanguageId;
            identity.Append('\n').Append(display).Append(':').Append(language).Append(':').Append(snapshot.ContentHash);
            var text = snapshot.Text.ReplaceLineEndings("\n");
            var declarations = SourceDeclarations.Find(path, text, language);
            var declaration = 0;
            var filename = Path.GetFileName(path);
            int start = 0, line = 1;
            while (start <= text.Length)
            {
                token.ThrowIfCancellationRequested();
                if (chunks.Count >= 20000) { limited = true; break; }
                // A generated/minified file can have one enormous line. Never exceed the lexical tokenizer's
                // input budget or invent line numbers for a fragment of such a line.
                int end = start, count = 0;
                do
                {
                    int next = text.IndexOf('\n', count == 0 ? start : end + 1);
                    if (next < 0) next = text.Length;
                    if (next - start > 60000 && count > 0) break;
                    end = next;
                    count++;
                } while (end < text.Length && count < 80 && end - start < 60000);
                if (end - start > 60000) limited = true;
                else
                {
                    while (declaration + 1 < declarations?.Count && declarations[declaration + 1].Line <= line) declaration++;
                    var symbol = declarations?.Count > 0 && declarations[declaration].Line < line + count ? declarations[declaration].Name : filename;
                    chunks.Add(new(display, snapshot.ContentHash, symbol, line, line + count - 1, text[start..end], language));
                }
                line += count;
                start = end + 1;
            }
        }
        if (limited) notices.Add(PompLanguage.Pick("작업 영역 소스 한도에 도달했어요. 일부 파일 또는 긴 줄을 제외했어요.", "Workspace source budget reached. Some files or long lines were omitted."));
        if (skipped > 0) notices.Add(PompLanguage.Pick("읽을 수 없거나 지원되지 않는 문서 {0}개를 제외했어요.", "Omitted {0} unavailable, unsupported, binary or oversized workspace documents.", skipped));
        rpc.CheckRoot(root);
        return new(ContentHash.Compute(identity.ToString()), chunks, notices);
    }

    public async Task<CodeReviewResult> ReviewAsync(string root, string? path, CancellationToken token)
    {
        rpc.CheckRoot(root);
        var (files, limited) = await ListAsync(path == null ? null : rpc.Resolve(path), token);
        var result = await CodeReviewScan.RunAsync(rpc.Guard, files.Keys, (file, ct) => ReadAsync(file, files[file], ct), adapters.ErrorList, limited, token);
        rpc.CheckRoot(root);
        return result;
    }
    public async Task<bool> VerifyEvidenceAsync(string root, string path, string hash, int line, string evidence, CancellationToken token)
    {
        rpc.CheckRoot(root);
        var file = rpc.Resolve(path);
        var (files, _) = await ListAsync(file, token);
        if (line < 1 || !files.TryGetValue(file, out var source)) return false;
        var snapshot = await ReadAsync(file, source, token);
        if (snapshot == null || snapshot.ContentHash != hash) return false;
        var text = snapshot.Text.ReplaceLineEndings("\n");
        var start = 0;
        for (int i = 1; i < line; i++) if ((start = text.IndexOf('\n', start) + 1) == 0) return false;
        var end = text.IndexOf('\n', start);
        var found = text.IndexOf(evidence.ReplaceLineEndings("\n"), start, StringComparison.Ordinal);
        return found >= 0 && (end < 0 || found < end);
    }
    public Task<bool> NavigateAsync(string root, string path, int line, CancellationToken token)
    {
        rpc.CheckRoot(root);
        return adapters.Editor.OpenDocumentAsync(path, line, token);
    }
}
