using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Features;
using Pomp.Json;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Hosting;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Tests;

internal static class HostServicesTests
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    /// <summary>Runs <see cref="ClipboardChild"/> in a window station of its own: a clipboard that is never the user's.</summary>
    public static async Task ClipboardAsync()
    {
        nint original = GetProcessWindowStation(), station = CreateWindowStationW(null, 0, 0x37F /* WINSTA_ALL_ACCESS */, 0);
        Check(station != 0 && SetProcessWindowStation(station), "No private window station: " + Marshal.GetLastPInvokeError());
        var desktop = CreateDesktopW("clipboard", 0, 0, 0, 0x1FF, 0);
        SetProcessWindowStation(original);
        try
        {
            var name = new StringBuilder(256);
            Check(desktop != 0 && GetUserObjectInformationW(station, 2 /* UOI_NAME */, name, 512, out _), "No private desktop: " + Marshal.GetLastPInvokeError());
            var start = new StartupInfo { Size = Marshal.SizeOf<StartupInfo>(), Desktop = name + @"\clipboard" };
            var program = Environment.ProcessPath!;
            var command = Path.GetFileNameWithoutExtension(program).Equals("dotnet", StringComparison.OrdinalIgnoreCase)
                ? $"\"{program}\" \"{typeof(HostServicesTests).Assembly.Location}\" --clipboard-child" : $"\"{program}\" --clipboard-child";
            Check(CreateProcessW(null, new StringBuilder(command), 0, 0, false, 0x08000000 /* CREATE_NO_WINDOW */, 0, null, ref start, out var created),
                "Cannot start the clipboard child: " + Marshal.GetLastPInvokeError());
            CloseHandle(created.Thread);
            using var handle = new Microsoft.Win32.SafeHandles.SafeWaitHandle(created.Process, ownsHandle: true);
            for (var i = 0; ; i++)
            {
                Check(GetExitCodeProcess(created.Process, out var code) && i < 100, "The clipboard child did not end.");
                if (code != 259 /* STILL_ACTIVE */) { Check(code == 0, $"The clipboard child failed at check {code}."); return; }
                await Task.Delay(100);
            }
        }
        finally
        {
            CloseDesktop(desktop);
            CloseWindowStation(station);
        }
    }

    /// <summary>The number of the failed check, or 0. The child has no console the parent reads.</summary>
    public static int ClipboardChild()
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(6, 1)) return -1;
        var step = 0;
        void Check(bool condition, string message) { step++; HostServicesTests.Check(condition, message); }
        try
        {
            var station = new StringBuilder(256);
            Check(GetUserObjectInformationW(GetProcessWindowStation(), 2 /* UOI_NAME */, station, 512, out _) && station.ToString() != "WinSta0", "This is the user's clipboard.");
            Put(); // Windows shares one such station among the processes of a logon.
            (IReadOnlyList<string>, byte[]?) Read() => ClipboardFiles.ReadAsync(default).GetAwaiter().GetResult();
            var (none, nothing) = Read();
            Check(none.Count == 0 && nothing == null, "An empty clipboard produced files.");

            string[] files = [@"C:\폴더\한글 파일.cs", @"\\server\share\b.txt"];
            var list = Encoding.Unicode.GetBytes(string.Join('\0', files) + "\0\0");
            var drop = new byte[20 + list.Length];
            drop[0] = 20; // DROPFILES.pFiles
            drop[16] = 1; // fWide
            list.CopyTo(drop, 20);
            var png = new byte[] { 0x89, 0x50, 0x4E, 0x47, 1, 2, 3 };
            var dib = new byte[40 + 8];
            BitConverter.TryWriteBytes(dib.AsSpan(0), 40);
            BitConverter.TryWriteBytes(dib.AsSpan(4), 2); // width
            BitConverter.TryWriteBytes(dib.AsSpan(8), 1); // height
            dib[12] = 1; // planes
            dib[14] = 32; // bits
            new byte[] { 0, 0, 255, 0, 0, 255, 0, 0 }.CopyTo(dib, 40); // red, green

            var custom = RegisterClipboardFormatW("PNG");
            Put((8, dib), (custom, png), (15, drop));
            var (paths, image) = Read();
            Check(paths.SequenceEqual(files) && image == null, "Copied files lost to an image, or a path was misread.");
            Put((8, dib), (custom, png));
            (paths, image) = Read();
            Check(paths.Count == 0 && image![..png.Length].SequenceEqual(png), "The source program's PNG was not kept.");
            Put((8, dib));
            (_, image) = Read();
            using var bitmap = new Bitmap(new MemoryStream(image!));
            Check(bitmap.Width == 2 && bitmap.GetPixel(0, 0).ToArgb() == Color.Red.ToArgb() && bitmap.GetPixel(1, 0).ToArgb() == Color.Lime.ToArgb(),
                "A captured bitmap was not converted.");
            return 0;
        }
        catch (Exception) { return Math.Max(step, 1); }
    }

    private static void Put(params (uint Format, byte[] Data)[] items)
    {
        Check(OpenClipboard(0) && EmptyClipboard(), "Cannot open the private clipboard.");
        try
        {
            foreach (var (format, data) in items)
            {
                var memory = GlobalAlloc(2, (nuint)data.Length);
                Marshal.Copy(data, 0, GlobalLock(memory), data.Length);
                GlobalUnlock(memory);
                Check(SetClipboardData(format, memory) != 0, "Cannot fill the private clipboard.");
            }
        }
        finally { CloseClipboard(); }
    }

    public static async Task DroppedAsync()
    {
        using var temp = new Folder();
        var known = temp.Write(@"src\deep\한글.cs", "known");
        var modified = new DateTimeOffset(File.GetLastWriteTimeUtc(known)).ToUnixTimeMilliseconds();
        var rpc = temp.Scope(new Peer());
        var data = Convert.ToBase64String("other"u8);
        var paths = await DroppedFiles.LocateAsync(rpc,
            [new("한글.cs", 5, modified, data), new("한글.cs", 5, modified - 5000, data), new("copy.txt", 5, 0, data)], default);
        Check(paths[0] == known, "A file of the workspace was copied.");
        Check(paths[1] != known && Path.GetFileName(paths[1]) == "한글.cs" && await File.ReadAllTextAsync(paths[1]) == "other", "A different file of the same name was taken for the workspace's.");
        Check(paths[2].StartsWith(Path.Combine(temp.Root, ".pomp", "local", "vscode", "clipboard")), "The copy is not beside the pasted images.");
        foreach (var refused in new DroppedFile[] { new("big.bin", 1L << 40, 0, null), new(@"..\escape.txt", 5, 0, data), new("a:b", 5, 0, data) })
        {
            try { await DroppedFiles.LocateAsync(rpc, [refused], default); }
            catch (Exception ex) when (ex is InvalidOperationException or ArgumentException) { continue; }
            throw new InvalidOperationException("Accepted " + refused.Name);
        }
    }

    public static Task DraggedAsync()
    {
        static byte[] Pickle(params string[] texts)
        {
            using var stream = new MemoryStream();
            using var writer = new BinaryWriter(stream);
            writer.Write(0u);
            writer.Write(texts.Length / 2);
            foreach (var text in texts)
            {
                writer.Write(text.Length);
                writer.Write(System.Text.Encoding.Unicode.GetBytes(text));
                if (text.Length % 2 != 0) writer.Write((short)0);
            }
            return stream.ToArray();
        }
        var data = Pickle("CodeEditors", "[]]", "application/vnd.code.uri-list", "file:///c%3A/repo/%ED%95%9C%EA%B8%80%20a.cs\r\nfile://server/share/b.md\r\nuntitled:c");
        Check(DraggedFiles.Resources(data) is [@"c:\repo\한글 a.cs", @"\\server\share\b.md"], "The resources of a VS Code drag were not read.");
        Check(DraggedFiles.Resources(Pickle("text/plain", @"C:\a.cs")).Count == 0, "Dragged text was taken for a file.");
        for (var length = 0; length < data.Length; length++) DraggedFiles.Resources(data.AsSpan(0, length));

        var window = new ChatDropTarget.Bounds(100, 50, 1700, 950);
        // On the right it follows the right edge: a wider side bar or window moves the left one.
        var right = new ChatInsets(900, 40, 10, null);
        Check(ChatDropTarget.Locate(window, 1.5, right, 300, 600) == new ChatDropTarget.Bounds(1385, 110, 1685, 710), "Wrong place on the right.");
        Check(ChatDropTarget.Locate(window with { Right = 1900 }, 1.5, right, 400, 600).Right == 1885, "The chat did not follow the right edge.");
        Check(ChatDropTarget.Locate(window, 1, new(48, 35, 1200, null), 352, 800) == new ChatDropTarget.Bounds(148, 85, 500, 885), "Wrong place on the left.");
        Check(ChatDropTarget.Locate(window, 1, new(null, null, 0, 22), 300, 800) == new ChatDropTarget.Bounds(1400, 128, 1700, 928), "Wrong place before the first mouse event.");
        return Task.CompletedTask;
    }

    public static async Task RecycleAsync()
    {
        using var temp = new Folder();
        var file = temp.Write("a.jsonl", "keep");
        var environment = new VsCodeHostEnvironment(new(temp.Root, temp.Root, temp.Root, "1.95.0"),
            temp.Scope(new Peer()), new(temp.Root, new()), new(new HashSet<string>(), false, false, false));
        try { await environment.RecycleAsync([file, Path.Combine(temp.Root, "missing.jsonl")], default); }
        catch (InvalidOperationException ex) when (ex.Message is "대화 파일을 휴지통으로 옮기지 못했어요." or "Could not move the conversation files to the Recycle Bin.")
        {
            Check(File.Exists(file), "A failed operation recycled one of the two files.");
            return;
        }
        throw new InvalidOperationException("A missing file was reported as recycled.");
    }

    /// <summary>The second build waits for the first, then for the user's own build, and says so.</summary>
    public static async Task BuildQueueAsync()
    {
        using var temp = new Folder();
        var release = new TaskCompletionSource<JToken?>();
        var userBuild = false;
        var runs = 0;
        var peer = new Peer { Respond = (method, _) => method switch
        {
            "vscode/build.state" => Task.FromResult<JToken?>(PompJson.ToJObject(new { running = userBuild, starting = false })),
            "vscode/tasks.resolve" => Task.FromResult<JToken?>(PompJson.ToJObject(new { runner = "task", task = "Build", signature = "s" })),
            "vscode/build.run" => ++runs == 1 ? release.Task : Task.FromResult<JToken?>(PompJson.ToJObject(new { succeeded = true })),
            _ => throw new InvalidOperationException(method),
        } };
        var rpc = temp.Scope(peer);
        var tasks = new VsCodeTasks(rpc, new DotNetWorkspace(rpc));
        var adapter = new VsCodeBuildAdapter(rpc, tasks);
        List<string> first = [], second = [];
        async Task<BuildResult> Build(List<string> progress)
        {
            BuildResult? result = null;
            var tool = tasks.Wrap(new BuildTool(async () => result = await adapter.BuildAsync(new() { Progress = new Status(progress) }, default)));
            using var call = await ((Pomp.Tools.IPreparedHostTool)tool).PrepareAsync(new("h", "t", tool.Definition.Name, new JObject(), null, null), default);
            await call.ExecuteAsync(default);
            return result!;
        }
        var building = Build(first);
        while (runs == 0) await Task.Delay(10);
        var queued = Build(second);
        while (second.Count == 0) await Task.Delay(10);
        Check(runs == 1 && !queued.IsCompleted, "A second build did not wait.");
        while (first.Count == 0) await Task.Delay(10);
        userBuild = true;
        release.SetResult(PompJson.ToJObject(new { succeeded = true }));
        Check((await building).Succeeded, "The first build failed.");
        while (second.Count == 1) await Task.Delay(10);
        Check(runs == 1, "A build started beside the user's.");
        userBuild = false;
        Check((await queued).Succeeded, "The queued build failed.");
        Check(first.SequenceEqual(["Building"]), "First build: " + string.Join(" | ", first));
        Check(second.SequenceEqual(["Waiting for another build_solution call to finish", "Waiting for the build already running in VS Code to finish"]),
            "Second build: " + string.Join(" | ", second));
    }

    private sealed class Status(List<string> lines) : IProgress<string>
    {
        public void Report(string value) => lines.Add(value);
    }

    private sealed class BuildTool(Func<Task> run) : Pomp.Tools.IHostTool
    {
        public Pomp.Tools.HostToolDefinition Definition { get; } = new()
        {
            Name = Pomp.Tools.HostToolNames.BuildSolution,
            Parameters = JObject.Parse("""{"properties":{"project":{},"configuration":{}}}"""),
        };
        public Pomp.Permissions.PermissionKind ResolvePermission(Pomp.Tools.HostToolInvocation invocation) => default;
        public Task<Pomp.Permissions.PermissionRequest?> DescribePermissionAsync(Pomp.Tools.HostToolInvocation invocation, CancellationToken token) => throw new NotSupportedException();
        public async Task<Pomp.Tools.HostToolResult> ExecuteAsync(Pomp.Tools.HostToolInvocation invocation, CancellationToken token)
        {
            await run();
            return Pomp.Tools.HostToolResult.Text("");
        }
    }

    public static Task LockAsync()
    {
        using var temp = new Folder();
        using var owner = WorkspaceLock.TryAcquire(temp.Root, out _, out var held);
        Check(owner != null && !held, "A free workspace was reported as held.");
        Check(WorkspaceLock.TryAcquire(temp.Root, out _, out held) == null && held, "Another window's lock was not recognized.");
        Check(WorkspaceLock.TryAcquire(Path.Combine(temp.Write("file", ""), "folder"), out var warning, out held) == null && !held && warning != null,
            "A folder that cannot be written was reported as another window's.");
        return Task.CompletedTask;
    }

    private sealed class Peer : IJsonRpcPeer
    {
        public Func<string, JObject, Task<JToken?>>? Respond { get; init; }
        public Task<JToken?> CallAsync(string method, JObject parameters, CancellationToken token, TimeSpan? timeout = null) =>
            Respond?.Invoke(method, parameters) ?? throw new InvalidOperationException(method);
        public void Notify(string method, object parameters) { }
    }

    private sealed class Folder : IDisposable
    {
        public string Root { get; } = Directory.CreateTempSubdirectory("pomp-host-test-").FullName;
        public WorkspaceRpc Scope(Peer peer) => new(peer, Root, 3, default);
        public string Write(string name, string text)
        {
            var path = Path.Combine(Root, name);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, text);
            return path;
        }
        public void Dispose() => Directory.Delete(Root, recursive: true);
    }

    [DllImport("user32.dll")] private static extern nint GetProcessWindowStation();
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] private static extern nint CreateWindowStationW(string? name, uint flags, uint access, nint security);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetProcessWindowStation(nint station);
    [DllImport("user32.dll")] private static extern bool CloseWindowStation(nint station);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] private static extern nint CreateDesktopW(string name, nint device, nint mode, uint flags, uint access, nint security);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] private static extern bool GetUserObjectInformationW(nint handle, int index, StringBuilder value, int bytes, out int needed);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] private static extern bool CreateProcessW(string? application, StringBuilder command,
        nint process, nint thread, bool inherit, uint flags, nint environment, string? directory, ref StartupInfo start, out ProcessInfo created);
    [DllImport("kernel32.dll")] private static extern bool GetExitCodeProcess(nint process, out int code);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(nint handle);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int Size;
        public string? Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short Show, Reserved2;
        public nint Reserved3, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo { public nint Process, Thread; public int ProcessId, ThreadId; }
    [DllImport("user32.dll")] private static extern bool CloseDesktop(nint desktop);
    [DllImport("user32.dll")] private static extern bool OpenClipboard(nint owner);
    [DllImport("user32.dll")] private static extern bool EmptyClipboard();
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern nint SetClipboardData(uint format, nint memory);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern uint RegisterClipboardFormatW(string name);
    [DllImport("kernel32.dll")] private static extern nint GlobalAlloc(uint flags, nuint count);
    [DllImport("kernel32.dll")] private static extern nint GlobalLock(nint handle);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(nint handle);
}
