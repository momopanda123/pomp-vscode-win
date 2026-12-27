using System.Text;
using Pomp.Hosting;
using Pomp.Json;
using Pomp.Tools;

namespace Pomp.VSCode.Host.Hosting;

internal sealed class WorkspaceLock : IDisposable
{
    private readonly FileStream _file;
    private WorkspaceLock(FileStream file) => _file = file;

    public static WorkspaceLock? TryAcquire(string root, out string? warning) => TryAcquire(root, out warning, out _);

    /// <param name="held">Another POMP window has the lock, as opposed to a folder that cannot be written.</param>
    public static WorkspaceLock? TryAcquire(string root, out string? warning, out bool held)
    {
        warning = null;
        held = false;
        FileStream? file = null;
        try
        {
            var guard = new PathGuard(root);
            var folder = guard.Resolve(".pomp/local/vscode");
            Directory.CreateDirectory(folder);
            file = new FileStream(guard.Resolve(Path.Combine(folder, "host.lock")), FileMode.OpenOrCreate, FileAccess.Write, FileShare.None);
            file.SetLength(0);
            file.Write(Encoding.UTF8.GetBytes(PompJson.Serialize(new { pid = Environment.ProcessId, timestamp = DateTimeOffset.UtcNow })));
            file.Flush();
            return new WorkspaceLock(file);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException or ArgumentException)
        {
            file?.Dispose();
            held = (ex.HResult & 0xffff) == 32; // ERROR_SHARING_VIOLATION
            warning = held
                ? PompLanguage.Pick("다른 창의 POMP가 이 폴더를 사용하고 있어요.", "Another POMP window is using this folder.")
                : PompLanguage.Pick("작업 영역에 쓸 수 없어요. 폴더 권한을 확인하세요. ", "The workspace is not writable. Check the folder permissions. ") + ex.Message;
            return null;
        }
    }

    // Keep the file: deleting it after closing would race with the next owner.
    public void Dispose() => _file.Dispose();
}
