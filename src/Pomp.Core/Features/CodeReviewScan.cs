using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Pomp.Adapters;
using Pomp.Hosting;
using Pomp.Tools;

namespace Pomp.Features
{
    /// <summary>Review the same guarded source set as search. Prioritize diagnostic locations for live evidence.</summary>
    public static class CodeReviewScan
    {
        public static async Task<CodeReviewResult> RunAsync(PathGuard guard, IReadOnlyCollection<string> paths,
            Func<string, CancellationToken, Task<BufferSnapshot?>> read, IErrorListAdapter errors, bool limited, CancellationToken token)
        {
            var notices = new List<string>();
            var findings = new List<ReviewFinding>();
            var pending = new HashSet<string>(paths, StringComparer.OrdinalIgnoreCase);
            var hashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            int attempts = 0, files = 0, characters = 0, hashCharacters = 0, omitted = 0;
            bool sourceLimit = false;
            async Task<BufferSnapshot?> CaptureAsync(string file)
            {
                if (attempts >= 2000 || characters >= 8000000) { sourceLimit = true; return null; }
                attempts++;
                var snapshot = await read(file, token).ConfigureAwait(false);
                if (snapshot == null) { omitted++; return null; }
                characters += snapshot.Text.Length;
                if (characters > 8000000) { sourceLimit = true; return null; }
                files++;
                var display = guard.ToDisplayPath(file);
                if (hashCharacters + display.Length + snapshot.ContentHash.Length <= 12000)
                {
                    hashes.Add(display, snapshot.ContentHash);
                    hashCharacters += display.Length + snapshot.ContentHash.Length;
                }
                return snapshot;
            }

            var rows = paths.Count == 0 ? Array.Empty<ErrorListItem>() :
                await errors.ReadAsync(new ErrorListFilter { WorkspaceRoot = guard.Root, OrderByLocation = true, MaxItems = 0 }, token).ConfigureAwait(false);
            var snapshots = new Dictionary<string, BufferSnapshot?>(StringComparer.OrdinalIgnoreCase);
            foreach (var row in rows)
            {
                token.ThrowIfCancellationRequested();
                // Only match absolute paths from the workspace source catalog. Ignored files must not leak through Problems.
                var file = row.File ?? string.Empty;
                if (!pending.Contains(file) && !snapshots.ContainsKey(file)) continue;
                if (findings.Count >= 200)
                {
                    limited = true;
                    notices.Add(PompLanguage.Pick("추가 편집기 진단 제외", "Additional editor diagnostics omitted."));
                    break;
                }
                if (!snapshots.TryGetValue(file, out var snapshot))
                {
                    pending.Remove(file);
                    snapshots[file] = snapshot = await CaptureAsync(file).ConfigureAwait(false);
                }
                var line = Math.Max(0, Math.Min(10000000, row.Line ?? 0));
                var severity = row.Severity == ErrorSeverity.Error ? "error" : row.Severity == ErrorSeverity.Warning ? "warning" : "suggestion";
                // A live line is context, not proof that an older diagnostic still applies.
                var evidence = snapshot != null && line > 0 ? Bound(TextLines.Extract(snapshot.Text, line, line).FirstOrDefault().Value ?? "", 500) : "";
                findings.Add(new ReviewFinding("ide", severity, Bound(row.Code ?? "", 100), Bound(row.Description, 1000), file, line, snapshot?.ContentHash ?? "", evidence));
            }
            foreach (var path in paths)
            {
                token.ThrowIfCancellationRequested();
                if (sourceLimit) break;
                if (pending.Contains(path)) await CaptureAsync(path).ConfigureAwait(false);
            }

            notices.Add(PompLanguage.Pick(
                "소스 {0}개 읽음 · 기존 편집기 진단 {1}개. 컴파일이나 분석기를 새로 실행하지 않았어요. read_buffer로 현재 코드를 확인하세요.",
                "Sources read: {0} · existing editor diagnostics: {1}. No new compiler or analyzer run. Inspect current code with read_buffer.",
                files, findings.Count));
            if (omitted > 0) notices.Add(PompLanguage.Pick("읽을 수 없거나 너무 큰 파일 {0}개 제외", "Unreadable, binary or oversized files omitted: {0}", omitted));
            if (limited || sourceLimit) notices.Add(PompLanguage.Pick("검토 범위가 제한됐어요. 파일 언어와 제외 설정을 확인하세요.", "Review coverage is limited. Check language modes and exclusions."));
            if (files > hashes.Count) notices.Add(PompLanguage.Pick("sources에는 해시 {0}개만 표시해요.", "sources lists only {0} source hashes.", hashes.Count));
            return new CodeReviewResult(findings, notices) { SourceHashes = hashes, Limited = limited || omitted > 0 || sourceLimit || files > hashes.Count };
        }

        private static string Bound(string text, int limit) => text.Length <= limit ? text : text.Substring(0, limit);
    }
}
