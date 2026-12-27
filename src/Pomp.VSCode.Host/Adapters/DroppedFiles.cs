using System.Diagnostics;
using System.IO.Enumeration;
using Pomp.Hosting;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>A file dropped on the chat page as the page sees it: never a path. <c>LastModified</c> is Unix milliseconds, <c>Data</c> base64 (absent above the page's size limit).</summary>
internal sealed record DroppedFile(string Name, long Size, long LastModified, string? Data);

/// <summary>Finds a file the page got without its path (ChatDropTarget did not take the drag) in the workspace by name, size and time, else keeps a copy beside the pasted images.</summary>
internal static class DroppedFiles
{
    private static readonly TimeSpan SearchLimit = TimeSpan.FromMilliseconds(500);

    public static async Task<IReadOnlyList<string>> LocateAsync(WorkspaceRpc rpc, IReadOnlyList<DroppedFile> files, CancellationToken token)
    {
        var paths = Find(rpc.Root, files, token);
        for (var i = 0; i < files.Count; i++) paths[i] ??= await SaveAsync(rpc, files[i], token);
        return paths!;
    }

    private static string?[] Find(string root, IReadOnlyList<DroppedFile> files, CancellationToken token)
    {
        var found = new string?[files.Count];
        var elapsed = Stopwatch.StartNew();
        int Match(ref FileSystemEntry entry)
        {
            if (entry.IsDirectory) return -1;
            for (var i = 0; i < files.Count; i++)
                if (found[i] == null && entry.Length == files[i].Size && entry.FileName.Equals(files[i].Name, StringComparison.OrdinalIgnoreCase) &&
                    Math.Abs(entry.LastWriteTimeUtc.ToUnixTimeMilliseconds() - files[i].LastModified) <= 1) return i;
            return -1;
        }
        var matches = new FileSystemEnumerable<(int Index, string Path)>(root, (ref FileSystemEntry entry) => (Match(ref entry), entry.ToFullPath()),
            new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true, AttributesToSkip = FileAttributes.ReparsePoint })
        {
            ShouldIncludePredicate = (ref FileSystemEntry entry) => Match(ref entry) >= 0,
            ShouldRecursePredicate = (ref FileSystemEntry entry) => !token.IsCancellationRequested && elapsed.Elapsed < SearchLimit &&
                entry.FileName is not (".git" or "node_modules"),
        };
        foreach (var (index, path) in matches)
        {
            found[index] = path;
            if (!found.Contains(null)) break;
        }
        token.ThrowIfCancellationRequested();
        return found;
    }

    private static async Task<string> SaveAsync(WorkspaceRpc rpc, DroppedFile file, CancellationToken token)
    {
        if (file.Data == null)
            throw new InvalidOperationException(PompLanguage.Pick("파일이 너무 커요. 클립 버튼으로 첨부하세요: ", "The file is too large to drop. Attach it with the clip button: ") + file.Name);
        if (file.Name.Length is 0 or > 255 || file.Name.AsSpan().IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
            throw new ArgumentException(PompLanguage.Pick("파일 이름이 올바르지 않아요.", "The file name is not valid."));
        // A folder of its own keeps the name the user knows on the chip.
        var path = rpc.Resolve(Path.Combine(".pomp", "local", "vscode", "clipboard", "drop-" + Guid.NewGuid().ToString("N"), file.Name));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await File.WriteAllBytesAsync(path, Convert.FromBase64String(file.Data), token);
        return path;
    }
}
