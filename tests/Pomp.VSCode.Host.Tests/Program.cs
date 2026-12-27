using System.Diagnostics;
using System.IO.Pipes;
using System.Text;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Bridge;
using Pomp.Diagnostics;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Json;
using Pomp.Protocol;
using Pomp.Ui;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Hosting;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Tests;

internal static class Program
{
    private static async Task<int> Main(string[] args)
    {
        if (args is ["--clipboard-child"]) return HostServicesTests.ClipboardChild();
        if (args is ["--stdio-child"])
        {
            var running = global::Pomp.VSCode.Host.Program.Main([]);
            Console.WriteLine("ordinary library output");
            return await running;
        }
        (string Name, Func<Task> Run)[] tests =
        [
            ("duplex, cancellation and shutdown", DuplexAsync), ("stdio isolation and EOF", StdioAsync),
            ("external omp status", EngineAsync), ("omp launch boundary", LauncherAsync), ("a killed worker writes nothing more", KilledWorkerAsync), ("host control tools", ControlToolsAsync),
            ("unreadable package projects", PackagesAsync), ("workspace trust and stale generation", TrustAsync),
            ("single writer", WriterAsync), ("open document guard", OpenDocumentsAsync),
            ("buffer approval identity", BuffersAsync), ("Live edit reports", LiveReportsAsync), ("UI detach and replay", UiAsync),
            ("Git pathspecs, diffs, commit and push restrictions", GitAsync),
            ("inline source revalidation", InlineSourceAsync),
            ("settings isolation and restart decisions", SettingsAsync), ("TRX results", TrxAsync),
            ("editor context limits and speech", NestedSettingsAsync), ("loopback embeddings", EmbeddingsAsync),
            ("send shortcut normalization", ShortcutsAsync), ("live overlay settings", LiveSettingsAsync),
            ("role overrides are independent", RoleSettingsAsync), ("cross-window revocation", GrantsAsync),
            ("approval mode reset", ApprovalSettingsAsync),
            ("legacy role baselines", LegacyRolesAsync),
            ("Workspace languages", WorkspaceLanguageTests.RunAsync),
            ("Scoped UI editor documents", UiRoutingTests.RunAsync),
            ("Clipboard reference byte offsets", ClipboardAsync),
            ("Last background task completion notice", BackgroundCompletionAsync),
            ("Pasted files and images", HostServicesTests.ClipboardAsync), ("Dropped file contents", HostServicesTests.DroppedAsync),
            ("Files of a drag and the place of the chat", HostServicesTests.DraggedAsync),
            ("Recycling is all or nothing", HostServicesTests.RecycleAsync), ("Queued builds", HostServicesTests.BuildQueueAsync),
            ("Held and unwritable workspaces", HostServicesTests.LockAsync),
        ];
        int failures = 0;
        foreach (var test in tests)
        {
            try { await test.Run().WaitAsync(TimeSpan.FromSeconds(25)); Console.WriteLine("PASS " + test.Name); }
            catch (Exception ex) { failures++; Console.Error.WriteLine($"FAIL {test.Name}: {ex}"); }
        }
        return failures == 0 ? 0 : 1;
    }

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
    private static async Task<T> ThrowsAsync<T>(Func<Task> action) where T : Exception
    {
        try { await action(); }
        catch (T ex) { return ex; }
        throw new InvalidOperationException("Expected " + typeof(T).Name);
    }
    private static JObject Obj(object value) => PompJson.ToJObject(value);

    private static async Task BackgroundCompletionAsync()
    {
        using var temp = new Sandbox();
        var peer = new Peer();
        var environment = new VsCodeHostEnvironment(new(temp.Root, temp.Root, temp.Root, "1.95.0"),
            temp.Scope(peer), new(temp.Root, new()), new(new HashSet<string>(), false, false, false));
        await environment.UpdateBackgroundTasksAsync("Building", null, default);
        await environment.UpdateBackgroundTasksAsync("", "Build complete", default);
        var final = peer.Notifications.Last(n => n.Method == "host/backgroundTasks").Parameters;
        Check(final["tasks"] is JArray { Count: 0 } && final.Value<string>("notice") == "Build complete",
            "Finishing the last task must clear the running indicator without losing the completion message.");
    }

    private static Task ClipboardAsync()
    {
        var bytes = ReferenceClipboard.Html("한글 <sample> & \"a\"", "data-pomp-paths=\"1\"");
        var header = Encoding.ASCII.GetString(bytes, 0, 105);
        int Offset(string key) => int.Parse(header.Split(key + ":")[1][..10]);
        int start = Offset("StartFragment"), end = Offset("EndFragment");
        var fragment = Encoding.UTF8.GetString(bytes, start, end - start);
        Check(fragment.StartsWith("<span data-pomp-paths=\"1\"") && fragment.EndsWith("</span>") &&
            fragment.Contains("한글 &lt;sample&gt; &amp; &quot;a&quot;") && Offset("EndHTML") == bytes.Length - 1 && bytes[^1] == 0, "Invalid Windows HTML clipboard fragment.");
        return Task.CompletedTask;
    }

    private static async Task DuplexAsync()
    {
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var name = "pomp-" + Guid.NewGuid().ToString("N");
        using var serverPipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
        using var clientPipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        await Task.WhenAll(serverPipe.WaitForConnectionAsync(stop.Token), clientPipe.ConnectAsync(stop.Token));
        using var server = new JsonRpcServer(serverPipe, serverPipe);
        using var client = new JsonRpcServer(clientPipe, clientPipe);
        var pending = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cancelled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var listen = server.RunAsync(async (method, args, token) =>
        {
            if (method == "host/outer") return await server.CallAsync("vscode/read", args, token);
            if (method == "host/wait")
            {
                pending.TrySetResult();
                try { await Task.Delay(Timeout.InfiniteTimeSpan, token); }
                finally { if (token.IsCancellationRequested) cancelled.TrySetResult(); }
            }
            return new { value = args.Value<int>("n") + 1 };
        }, stop.Token);
        var listenClient = client.RunAsync(async (method, args, token) =>
        {
            Check(method == "vscode/read", "Unexpected reverse RPC.");
            return await client.CallAsync("host/nested", args, token);
        }, stop.Token);
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        var blocked = client.CallAsync("host/wait", new(), cancel.Token);
        await pending.Task.WaitAsync(stop.Token);
        var calls = Enumerable.Range(0, 8).Select(n => client.CallAsync("host/outer", Obj(new { n }), stop.Token)).ToArray();
        var replies = await Task.WhenAll(calls);
        for (int i = 0; i < replies.Length; i++) Check((int?)replies[i]?["value"] == i + 1, "Mismatched reverse response.");
        cancel.Cancel();
        await ThrowsAsync<OperationCanceledException>(() => blocked);
        await cancelled.Task.WaitAsync(stop.Token);
        await client.CallAsync("host/shutdown", new(), stop.Token);
        await listen;
        await stop.CancelAsync();
        await listenClient;
    }

    private static async Task StdioAsync()
    {
        var start = new ProcessStartInfo(Environment.ProcessPath!)
        {
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            UseShellExecute = false, CreateNoWindow = true, StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8,
        };
        if (Path.GetFileNameWithoutExtension(start.FileName).Equals("dotnet", StringComparison.OrdinalIgnoreCase)) start.ArgumentList.Add(typeof(Program).Assembly.Location);
        start.ArgumentList.Add("--stdio-child");
        using var child = Process.Start(start)!;
        try
        {
            var stderr = child.StandardError.ReadToEndAsync();
            await child.StandardInput.WriteLineAsync(PompJson.Serialize(new { jsonrpc = "2.0", id = "17", method = "host/ping", @params = new { echo = "편집\nline" } }));
            var line = await child.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(8));
            var response = PompJson.ParseObject(line!);
            Check((string?)response["id"] == "17" && (string?)response["result"]?["echo"] == "편집\nline", "Protocol corruption or UTF-8 mismatch.");
            child.StandardInput.Close();
            await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(4));
            Check(child.ExitCode == 0 && await child.StandardOutput.ReadToEndAsync() == "", "EOF did not end a clean protocol stream.");
            Check((await stderr).Contains("ordinary library output", StringComparison.Ordinal), "Console output was not redirected to stderr.");
        }
        finally { if (!child.HasExited) child.Kill(entireProcessTree: true); }
    }

    private static async Task EngineAsync()
    {
        using var workspace = new Sandbox();
        using var user = new Sandbox();
        using var app = new VsCodeHostApplication(new Peer());
        await ThrowsAsync<JsonRpcException>(() => app.HandleAsync("host/engineVersion", new(), default));
        var omp = Path.Combine(user.Root, "omp.cmd");
        await File.WriteAllTextAsync(omp, "@echo off\r\necho omp/1.2.3\r\n");
        // The extension directory has no omp folder.
        var init = Obj((await app.HandleAsync("host/initialize", Obj(new
        {
            protocolVersion = 1, extensionDirectory = user.Root, dataDirectory = Path.Combine(user.Root, "data"), profileDirectory = Path.Combine(user.Root, "profile"),
            workspaceRoot = workspace.Root, workspaceRoots = new[] { workspace.Root }, rootGeneration = 1, isTrusted = true, capabilities = new[] { "editor" },
            settings = new { ompExecutablePath = omp },
        }), default))!);
        Check(init.Value<int>("protocolVersion") == 1 && !string.IsNullOrEmpty(init.Value<string>("hostVersion")) && init.Value<bool>("singleWriterLockAcquired")
            && init["supportedTools"] is JArray { Count: > 0 }, "The workspace did not open without a bundled omp: " + init);

        async Task<JObject> Status(string path)
        {
            await app.HandleAsync("host/updateSettings", Obj(new { rootGeneration = 1, settings = new { ompExecutablePath = path } }), default);
            return Obj((await app.HandleAsync("host/engineVersion", new(), default))!);
        }
        var status = Obj((await app.HandleAsync("host/engineVersion", new(), default))!);
        Check(status.Value<bool>("found") && status.Value<string>("source") == "settings" && status.Value<string>("version") == "1.2.3" &&
            status.Value<string>("path") == omp && status.Value<string>("error") == null, "The configured omp was not reported: " + status);

        status = await Status(Path.Combine(user.Root, "missing.exe"));
        Check(status.Value<string>("error")?.Contains("missing.exe") == true && !status.Value<bool>("found"), "A broken configured path was not reported: " + status);
        // A start refuses the broken path, so another omp of the PC is not the engine either.
        var path = Environment.GetEnvironmentVariable("PATH");
        try
        {
            Environment.SetEnvironmentVariable("PATH", user.Root + ";" + path);
            status = await Status(Path.Combine(user.Root, "missing.exe"));
            Check(!status.Value<bool>("found") && status.Value<string>("path") == null && status.Value<string>("error")?.Contains("missing.exe") == true, "An omp that is not used was reported as the engine: " + status);
            status = await Status("");
            Check(status.Value<bool>("found") && status.Value<string>("path") == omp && status.Value<string>("source") == "PATH", "The omp on PATH was not found: " + status);
        }
        finally { Environment.SetEnvironmentVariable("PATH", path); }

        var silent = Path.Combine(user.Root, "silent.cmd");
        await File.WriteAllTextAsync(silent, "@echo off\r\n");
        status = await Status(silent);
        Check(status.Value<bool>("found") && status.Value<string>("version") == null && !string.IsNullOrEmpty(status.Value<string>("error")), "An unknown version was not explained: " + status);

        var marker = Path.Combine(user.Root, "ran.txt");
        var inside = Path.Combine(workspace.Root, "omp.cmd");
        await File.WriteAllTextAsync(inside, $"@echo off\r\necho ran> \"{marker}\"\r\necho omp/6.6.6\r\n");
        status = await Status(inside);
        Check(!string.IsNullOrEmpty(status.Value<string>("error")) && status.Value<string>("version") == null && !File.Exists(marker), "A version check ran a program of the workspace: " + status);
    }

    private static async Task LauncherAsync()
    {
        using var workspace = new Sandbox();
        using var user = new Sandbox();
        using var lifetime = new CancellationTokenSource();
        var launcher = new WorkspaceSession.WorkspaceProcessLauncher(new WorkspaceRpc(new Peer(), workspace.Root, 3, lifetime.Token), NullPompLogger.Instance);
        const string script = "@echo off\r\necho [%POMP_ROOT_GENERATION%]\r\n";
        async Task<string> Run(string path, params string[] arguments)
        {
            var options = new OmpLaunchOptions { ExecutablePath = path, WorkingDirectory = user.Root };
            foreach (var argument in arguments) options.Arguments.Add(argument);
            using var process = launcher.Start(options);
            process.StandardInput.Dispose();
            return (await new StreamReader(process.StandardOutput).ReadToEndAsync()).Trim();
        }
        Directory.CreateDirectory(Path.Combine(workspace.Root, "tools"));
        foreach (var name in new[] { "omp.cmd", @"tools\omp.cmd" }) await File.WriteAllTextAsync(Path.Combine(workspace.Root, name), script);
        foreach (var path in new[]
        {
            Path.Combine(workspace.Root, "omp.cmd"), Path.Combine(workspace.Root, "tools", "omp.cmd"), workspace.Root.ToUpperInvariant() + @"\omp.cmd",
            Path.Combine(user.Root, "..", Path.GetFileName(workspace.Root), "omp.cmd"), Path.Combine(workspace.Root, "agy.exe"), Path.Combine(workspace.Root, "bun.exe"), "omp.cmd",
        })
            await ThrowsAsync<UnauthorizedAccessException>(() => Run(path));

        foreach (var name in new[] { "omp.cmd", "omp.bat", "custom-omp.cmd" })
        {
            var path = Path.Combine(user.Root, name);
            await File.WriteAllTextAsync(path, script);
            Check(await Run(path) == "[3]", "omp did not receive the workspace generation: " + name);
        }
        var powershell = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");
        Check(await Run(powershell, "-NoProfile", "-NonInteractive", "-Command", "'[' + $env:POMP_ROOT_GENERATION + ']'") == "[]", "The installer's PowerShell did not run, or was treated as omp.");

        lifetime.Cancel();
        await ThrowsAsync<OperationCanceledException>(() => Run(Path.Combine(user.Root, "omp.cmd")));
    }

    // stop-guard.ts leaves a private worker out because its process ends with the stop. That holds only while disposing it, which
    // comes before the end of the worker is reported, also ends every write of the process and of the ones it started.
    private static async Task KilledWorkerAsync()
    {
        using var user = new Sandbox();
        var powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        for (int round = 0; round < 3; round++)
        {
            string own = Path.Combine(user.Root, "own" + round), child = Path.Combine(user.Root, "child" + round);
            Directory.CreateDirectory(own);
            Directory.CreateDirectory(child);
            static string Loop(string folder) => $"$i=0; while ($true) {{ [IO.File]::WriteAllText('{folder}\\' + $i++, 'x') }}";
            var options = new OmpLaunchOptions { ExecutablePath = powershell, WorkingDirectory = user.Root };
            var nested = Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(Loop(child)));
            foreach (var argument in new[] { "-NoProfile", "-NonInteractive", "-Command", $"Start-Process -NoNewWindow '{powershell}' '-NoProfile -EncodedCommand {nested}'; " + Loop(own) }) options.Arguments.Add(argument);
            using (new SystemOmpProcessLauncher(NullPompLogger.Instance).Start(options))
                while (!File.Exists(Path.Combine(own, "20")) || !File.Exists(Path.Combine(child, "20"))) await Task.Delay(10);
            int[] Written() => [Directory.GetFiles(own).Length, Directory.GetFiles(child).Length];
            var stopped = Written();
            await Task.Delay(300);
            Check(Written().SequenceEqual(stopped), $"A killed worker went on writing: {string.Join('/', stopped)} -> {string.Join('/', Written())}");
        }
    }

    private static Task ControlToolsAsync()
    {
        using var temp = new Sandbox();
        string[] controls = ["delegate_task", "task_status", "task_cancel", "run_team", "computer", "team_message"];
        var rpc = temp.Scope(new Peer());
        var tools = new VsCodeSupportedTools(new HashSet<string> { "editor", "buffers" }, false, false, false);
        Check(controls.All(tools.Allows), "A host control tool is blocked.");
        Check(!tools.Allows("manage_git") && !tools.Allows("unknown"), "An unsupported tool is allowed.");
        using var adapters = new VsCodeAdapterFactory(rpc, new DotNetWorkspace(rpc), NullPompLogger.Instance, () => "s1");
        var environment = new VsCodeHostEnvironment(new(temp.Root, temp.Root, temp.Root, "1.95.0"), rpc, new(temp.Root, new()), tools);
        var registered = tools.CreateRegistry(adapters, environment, NullPompLogger.Instance).GetDefinitions().Select(d => d.Name).ToArray();
        Check(registered.Length > 0 && registered.All(tools.Names.Contains) && !registered.Intersect(controls).Any(), "The registry does not hold just the supported catalog tools: " + string.Join(", ", registered));
        return Task.CompletedTask;
    }

    private static async Task PackagesAsync()
    {
        using var temp = new Sandbox();
        foreach (var name in new[] { "First", "Second" }) await File.WriteAllTextAsync(Path.Combine(temp.Root, name + ".csproj"), "<Project>");
        var rpc = temp.Scope(new Peer());
        var solution = new VsCodeSolutionAdapter(rpc, new DotNetWorkspace(rpc), new VsCodeEditorAdapter(rpc));
        var rows = await solution.ListPackagesAsync(null, default);
        Check(rows.Select(r => r.Project).SequenceEqual(["First", "Second"]) && rows.All(r => !string.IsNullOrEmpty(r.Error) && r.Id == ""), "One unreadable project hid the others.");
        await ThrowsAsync<System.Xml.XmlException>(() => solution.ListPackagesAsync("First", default));
        await ThrowsAsync<OperationCanceledException>(() => solution.ListPackagesAsync(null, new CancellationToken(true)));
    }

    private static async Task TrustAsync()
    {
        using var temp = new Sandbox();
        var peer = new Peer();
        using var app = new VsCodeHostApplication(peer);
        var root = temp.Root;
        var parameters = Obj(new { protocolVersion = 1, extensionDirectory = root, dataDirectory = Path.Combine(root, "data"), profileDirectory = Path.Combine(root, "profile"),
            workspaceRoot = root, workspaceRoots = new[] { root }, rootGeneration = 7, isTrusted = false, capabilities = new[] { "editor", "git" } });
        var result = Obj((await app.HandleAsync("host/initialize", parameters, default))!);
        Check(!result.Value<bool>("singleWriterLockAcquired") && result["supportedTools"] is JArray { Count: 0 }, "Untrusted workspace received capabilities.");
        var ping = Obj((await app.HandleAsync("host/ping", new(), default))!);
        Check((string?)ping["engineState"] == "untrusted" && !Directory.Exists(Path.Combine(root, ".pomp")), "Untrusted initialization touched the workspace.");
        var refused = await ThrowsAsync<JsonRpcException>(() => app.HandleAsync("host/command", Obj(new { rootGeneration = 7, command = "restartEngine" }), default));
        Check(refused.Message.Contains("Trust") && peer.Calls.Count == 0, "Untrusted command reached an adapter.");
        var stale = await ThrowsAsync<JsonRpcException>(() => app.HandleAsync("host/setWorkspace", Obj(new { rootGeneration = 6, isTrusted = true }), default));
        Check(stale.Code == -32001, "Stale trust promotion accepted.");
        foreach (var method in new[] { "host/uiAttached", "host/uiMessage", "host/updateSettings" })
        {
            var invalid = await ThrowsAsync<JsonRpcException>(() => app.HandleAsync(method, new(), default));
            var previous = await ThrowsAsync<JsonRpcException>(() => app.HandleAsync(method, Obj(new { rootGeneration = 6 }), default));
            Check(invalid.Code == -32602 && previous.Code == -32001, "Unscoped or stale request admitted: " + method);
        }
    }

    private static Task WriterAsync()
    {
        using var temp = new Sandbox();
        using (var first = WorkspaceLock.TryAcquire(temp.Root, out var warning))
        {
            Check(first != null && warning == null, "First workspace writer refused.");
            using var second = WorkspaceLock.TryAcquire(temp.Root, out warning);
            Check(second == null && !string.IsNullOrWhiteSpace(warning), "Concurrent writer was not refused.");
        }
        var owner = PompJson.ParseObject(File.ReadAllText(Path.Combine(temp.Root, ".pomp", "local", "vscode", "host.lock")));
        Check(owner.Value<int>("pid") == Environment.ProcessId && owner["timestamp"] != null, "Missing lock owner.");
        using var next = WorkspaceLock.TryAcquire(temp.Root, out _);
        Check(next != null, "Released workspace remained locked.");
        return Task.CompletedTask;
    }

    private static async Task OpenDocumentsAsync()
    {
        using var temp = new Sandbox();
        var path = Path.Combine(temp.Root, "unsaved.cs");
        var row = Obj(new { path, documentVersion = 9, isDirty = true });
        var editor = new VsCodeEditorAdapter(temp.Scope(new Peer { Respond = (_, _) => new JArray(row) }));
        Check((await editor.GetOpenDocumentsAsync(default)).Single() is { IsDirty: true, DocumentVersion: 9 },
            "A dirty document lost its approval version.");
        row.Remove("isDirty");
        await ThrowsAsync<InvalidDataException>(() => editor.GetOpenDocumentsAsync(default));
        row["isDirty"] = false;
        row.Remove("documentVersion");
        await ThrowsAsync<InvalidDataException>(() => editor.GetOpenDocumentsAsync(default));
    }

    private static async Task BuffersAsync()
    {
        using var temp = new Sandbox();
        string path = Path.Combine(temp.Root, "한글 file.cs"), uri = new Uri(path).AbsoluteUri;
        if (OperatingSystem.IsWindows()) uri = uri.Replace(":/", "%3A/").Replace("file%3A/", "file:/");
        const string text = "first\r\nlast\r\n";
        string hash = ContentHash.Compute(text), changed = ContentHash.Compute("change\nlast\n");
        int version = 7;
        var peer = new Peer
        {
            Respond = (method, args) => method == "vscode/buffers.read"
                ? Obj(new { path, uri, documentVersion = version, rootGeneration = 3, editorEpoch = 5, documentId = "document1", text, contentHash = hash, isDirty = true })
                : Obj(new { applied = false, stale = args.Value<int>("expectedDocumentVersion") != version, error = "Stale version" }),
        };
        var rpc = temp.Scope(peer);
        using var adapters = new VsCodeAdapterFactory(rpc, new DotNetWorkspace(rpc), NullPompLogger.Instance, () => "s1");
        var buffer = adapters.Buffers;
        var request = new BufferEditRequest { Path = path, ExpectedContentHash = hash, ExpectedResultContentHash = changed, ExpectedWorkspaceRoot = temp.Root,
            Edits = [new() { StartLine = 1, EndLine = 1, NewLines = ["change"] }], UndoDescription = "one undo" };
        var pins = new VsCodeTextBufferAdapter.Approval();
        var snapshot = await buffer.WithApprovalAsync(pins, () => buffer.ReadAsync(path, default));
        Check(snapshot?.IsDirty == true && snapshot.Text == text, "Dirty editor content lost.");
        pins.Frozen = true;
        version++;
        await buffer.ReadAsync(path, default);
        await ThrowsAsync<InvalidOperationException>(() => buffer.WithApprovalAsync(pins, () => buffer.ReadAsync(path, default)));
        var reply = await buffer.ApplyEditsAsync(request, default);
        var args = peer.Calls.Last().Parameters;
        Check(reply.Stale && !reply.Applied && args.Value<string>("uri") == uri && args.Value<int>("expectedDocumentVersion") == 7 &&
            args.Value<long>("expectedRootGeneration") == 3 && args.Value<long>("rootGeneration") == 3 && args.Value<string>("expectedDocumentId") == "document1" &&
            args.Value<int>("expectedEditorEpoch") == 5 && args.Value<string>("expectedWorkspaceRoot") == temp.Root && args.Value<string>("expectedContentHash") == hash &&
            args.Value<string>("expectedResultContentHash") == changed && args.Value<string>("undoDescription") == "one undo" && (string?)args["edits"]?[0]?["newLines"]?[0] == "change",
            "A re-read upgraded the approved identity, or guard fields were not forwarded.");
        var count = peer.Calls.Count;
        request.ExpectedWorkspaceRoot = Path.Combine(temp.Root, "different");
        Check((await buffer.ApplyEditsAsync(request, default)).Stale && peer.Calls.Count == count, "An edit escaped the approved root.");
    }

    private static async Task LiveReportsAsync()
    {
        using var temp = new Sandbox();
        string path = Path.Combine(temp.Root, "code.cs");
        const string text = "one\r\ntwo\r\n";
        Peer peer = null!;
        peer = new Peer
        {
            Respond = (method, _) =>
            {
                if (method == "vscode/buffers.read") return Obj(new { path, uri = new Uri(path).AbsoluteUri, documentVersion = 1, text, contentHash = ContentHash.Compute(text) });
                Check(peer.Notifications.Count == 1, "The document can change before the extension knows whose edit it is.");
                return Obj(new { applied = true, newContentHash = "new" });
            },
        };
        var rpc = temp.Scope(peer);
        using var adapters = new VsCodeAdapterFactory(rpc, new DotNetWorkspace(rpc), NullPompLogger.Instance, () => "shown");
        var buffer = adapters.Buffers;
        var id = Guid.NewGuid();
        async Task Write(string file, string? before, string after)
        {
            await File.WriteAllTextAsync(file, after, new UTF8Encoding(encoderShouldEmitUTF8Identifier: true));
            var hash = System.Security.Cryptography.SHA256.HashData(await File.ReadAllBytesAsync(file));
            using (EditorSessionScope.Enter(new(temp.Root, "background", true, "task", "Title"))) await buffer.HoldDiskEditAsync(id, [file], default);
            await buffer.ShowDiskEditAsync(id, file, before == null ? null : Encoding.UTF8.GetBytes(before), hash, default);
        }
        await Write(path, "a\n", "b\n");
        Check(!buffer.TracksDiskEdits && peer.Notifications.Count == 0, "An edit was recorded with Live and bookmarks off.");

        buffer.AutoBookmarks = true;
        var agents = Path.Combine(temp.Root, "AGENTS.md");
        await Write(agents, "a\n", "b\n");
        Check(peer.Notifications.Count == 0, "Live follows an agent instruction file.");
        await Write(path, "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n", "ONE\r\nextra\r\ntwo\r\nthree\r\nfive\r\n");
        var report = peer.Notifications.Single();
        Check(report.Method == "host/liveEdit" && (string?)report.Parameters["sessionId"] == "background" && (string?)report.Parameters["taskId"] == "task" &&
            (string?)report.Parameters["title"] == "Title" && (string?)report.Parameters["afterHash"] == ContentHash.Compute("ONE\nextra\ntwo\nthree\nfive\n"), "The edit lost the conversation whose tool made it.");
        var hunks = report.Parameters["hunks"]!.Select(h => (h.Value<int>("start"), h.Value<int>("line"), h.Value<string>("before"), h.Value<string>("after"))).ToArray();
        Check(hunks.SequenceEqual([(0, 0, "one\n", "ONE\nextra\n"), (14, 3, "four\n", "")]), "The disk edit is not one change per changed block: " + report.Parameters["hunks"]);
        peer.Notifications.Clear();
        await Write(path, null, "new\n");
        Check((string?)peer.Notifications.Single().Parameters["hunks"]?[0]?["before"] == "", "A new file is not a change from nothing.");

        peer.Notifications.Clear();
        await buffer.ReadAsync(path, default);
        await buffer.ApplyEditsAsync(new BufferEditRequest { Path = path, ExpectedContentHash = ContentHash.Compute(text), Edits = [new() { StartLine = 1, EndLine = 1, NewLines = ["ONE"] }] }, default);
        var edit = peer.Notifications.Single().Parameters;
        Check((string?)edit["sessionId"] == "shown" && (string?)edit["beforeHash"] == ContentHash.Compute(text) && (string?)edit["edits"]?[0]?["newLines"]?[0] == "ONE", "The buffer edit was reported wrongly.");
    }

    private static async Task UiAsync()
    {
        using var temp = new Sandbox();
        var peer = new Peer();
        var channel = new JsonRpcUiChannel(temp.Scope(peer));
        var senders = new List<object?>();
        channel.MessageReceived += (sender, _) => senders.Add(sender);
        var ready = Obj(new { type = "ui/ready" });
        channel.SetAttached(true);
        Check(channel.Receive(ready), "Initial page rejected.");
        channel.SetAttached(false);
        Check(!channel.Receive(ready) && !channel.IsReady, "Detached UI accepted a command.");
        channel.SetAttached(true);
        Check(channel.Receive(ready) && senders.Count == 2 && senders.All(s => ReferenceEquals(s, channel)), "Page routing lost channel identity.");
        Check(!channel.Receive(Obj(new { type = "host/shutdown" })), "Webview escaped the UI protocol.");
        await channel.PostReplayAsync([new("chat/replayBegin"), new("chat/replayEnd")], default);
        Check(peer.Notifications.Single().Method == "ui/postReplay" && (string?)peer.Notifications[0].Parameters["frames"]?[1]?["type"] == "chat/replayEnd", "Replay order lost.");
        using var outside = new Sandbox();
        var scope = temp.Scope(new Peer());
        var file = Path.Combine(outside.Root, "note.txt");
        var pages = new JsonRpcUiChannel(scope);
        pages.SetAttached(true);
        pages.Receive(ready);
        JObject Send(object target) => Obj(new { type = "chat/send", payload = new { sessionId = "s1", clientMessageId = "m1", requestFiles = new[] { target } } });
        Check(!pages.Receive(Send(new { path = file }), "s1"), "The page named a file outside the workspace.");
        scope.Choose(file);
        Check(pages.Receive(Send(new { path = file }), "s1"), "A file the user chose was refused.");
        Check(!pages.Receive(Send(new { path = file, projectPath = file }), "s1"), "A chosen file brought a project from outside.");
    }

    private static async Task GitAsync()
    {
        using var temp = new Sandbox();
        var rpc = temp.Scope(new Peer());
        var cli = new WorkspaceProcess(rpc);
        async Task Git(params string[] args) => (await cli.RunAsync("git", args, default)).RequireSuccess();
        await Git("init", "--initial-branch=main");
        await Git("config", "user.name", "POMP Test");
        await Git("config", "user.email", "test@example.invalid");
        await Git("config", "commit.gpgsign", "false");
        await Git("config", "core.hooksPath", ".git/no-hooks");
        string path = Path.Combine(temp.Root, "a[1].txt");
        await File.WriteAllTextAsync(path, "one\n");
        await File.WriteAllTextAsync(Path.Combine(temp.Root, "a1.txt"), "untracked\n");
        var git = new VsCodeGitAdapter(rpc);
        var commit = await git.CommitAsync(new() { Message = "first\n\n--literal", Paths = ["a[1].txt"] }, default);
        Check(commit.Succeeded && commit.CommitId?.Length >= 40, "Git commit failed: " + commit.Error);
        var status = await git.GetStatusAsync(default);
        Check(status.Branch == "main" && status.HeadCommit == commit.CommitId && status.Changes.Single().Path == "a1.txt", "Literal pathspec or porcelain parsing failed.");
        await File.WriteAllTextAsync(path, "staged\n");
        await Git("--literal-pathspecs", "add", "--", "a[1].txt");
        await File.WriteAllTextAsync(path, "unstaged\n");
        var staged = await git.GetDiffAsync(new() { Staged = true, Path = path }, default);
        var unstaged = await git.GetDiffAsync(new() { Path = path }, default);
        Check(staged.Diff.Contains("+staged") && !staged.Diff.Contains("+unstaged") && unstaged.Diff.Contains("+unstaged"), "Index and work tree diffs mixed.");
        var small = await git.GetDiffAsync(new() { MaxChars = 10 }, default);
        Check(small.Truncated && small.Diff.Length == 10, "Diff exceeded its limit.");
        Check(!(await git.PushAsync(new() { Remote = "--mirror", Branch = "main" }, default)).Succeeded, "Unsafe remote accepted.");
        Check(!(await git.PushAsync(new() { Remote = "origin", Branch = "+main:main" }, default)).Succeeded, "Force branch accepted.");
        Check(!(await git.CommitAsync(new() { Message = "escape", Paths = ["../outside"] }, default)).Succeeded, "Out-of-root commit accepted.");
        var folder = Directory.CreateDirectory(Path.Combine(temp.Root, "sub")).FullName;
        await File.WriteAllTextAsync(Path.Combine(folder, "b.txt"), "b\n");
        var nested = new VsCodeGitAdapter(new WorkspaceRpc(new Peer(), folder, 3, default));
        Check(await nested.GetStatusAsync(default) is { IsRepository: true, Branch: "main" } sub && sub.RepositoryRoot == git.GetStatusAsync(default).Result.RepositoryRoot
            && sub.Changes.Any(c => c.Path == "sub/b.txt"), "A subfolder hid its repository.");
        Check((await nested.CommitAsync(new() { Message = "sub", Paths = ["b.txt"] }, default)).Succeeded
            && !(await nested.CommitAsync(new() { Message = "up", Paths = ["../a1.txt"] }, default)).Succeeded, "A subfolder commit failed or left the workspace.");
    }

    private static async Task InlineSourceAsync()
    {
        using var temp = new Sandbox();
        var path = Path.Combine(temp.Root, "inline.cs");
        const string text = "start\r\none two";
        var row = Obj(new { path, uri = new Uri(path).AbsoluteUri, documentVersion = 2, documentId = "open1", editorEpoch = 3,
            languageId = "csharp", isOpenInEditor = true, text, contentHash = ContentHash.Compute(text) });
        var rpc = temp.Scope(new Peer { Respond = (_, _) => row });
        using var adapters = new VsCodeAdapterFactory(rpc, new DotNetWorkspace(rpc), NullPompLogger.Instance, () => "s1");
        var completionArgs = Obj(new { uri = new Uri(path).AbsoluteUri, documentVersion = 2, documentId = "open1", line = 2, character = 5 });
        var completion = new WorkspaceSession.InlineDocument(adapters.Buffers, path,
            new() { Language = "csharp", Prefix = "one ", Suffix = "two" }, completionArgs);
        row["documentVersion"] = 3;
        await ThrowsAsync<InvalidOperationException>(() => completion.CheckAsync(default)); // Same text at first provider admission.
        row["documentVersion"] = 2;
        await completion.CheckAsync(default);
        row["languageId"] = "plaintext";
        await ThrowsAsync<InvalidOperationException>(() => completion.CheckAsync(default));
        row["languageId"] = "csharp";
        var captionArgs = Obj(new { uri = new Uri(path).AbsoluteUri, documentVersion = 2, documentId = "open1", position = 11 });
        var caption = new WorkspaceSession.InlineDocument(adapters.Buffers, path,
            new() { Language = "csharp", IsCaption = true, Selection = "two" }, captionArgs);
        await caption.CheckAsync(default);
        row["documentId"] = "reopened";
        await ThrowsAsync<InvalidOperationException>(() => caption.CheckAsync(default));
        row["documentId"] = "open1";
        row["isOpenInEditor"] = false;
        await ThrowsAsync<InvalidOperationException>(() => caption.CheckAsync(default));
        row["isOpenInEditor"] = true;
        void Fill(int length)
        {
            row["text"] = text + new string(' ', length - text.Length);
            row["contentHash"] = ContentHash.Compute((string)row["text"]!);
        }
        Fill(500_001);
        await ThrowsAsync<InvalidOperationException>(() => caption.CheckAsync(default)); // Captions stop at 500,000 characters.
        await completion.CheckAsync(default);
        Fill(2_000_001);
        await ThrowsAsync<InvalidOperationException>(() => completion.CheckAsync(default));
    }

    private static async Task SettingsAsync()
    {
        using var temp = new Sandbox();
        var settings = new VsCodePompSettings(temp.Root, new());
        Check(!settings.Update(Obj(new { wordCompletion = false, backgroundSessionIdleSeconds = 120, maxBackgroundSessions = 8 }))
            && !settings.WordCompletion && settings.BackgroundSessions.IdleTimeoutSeconds == 120 && settings.BackgroundSessions.MaxConcurrent == 8,
            "UI-only or background session setting restarted the engine or failed to apply.");
        Check(settings.Update(Obj(new { model = "local/test" })), "Model change did not request an engine restart.");
        Check(settings.Update(Obj(new { model = "local/test", ompExecutablePath = @" C:\tools\omp.exe " })) && settings.OmpExecutablePath == @"C:\tools\omp.exe",
            "The omp path was not applied with a restart.");
        Check(settings.Update(Obj(new { model = "local/test", ompExecutablePath = @"C:\tools\omp.exe", extraArguments = " --profile work " })) && settings.ExtraArguments == "--profile work",
            "The extra arguments were not applied with a restart.");
        Check(!settings.Update(Obj(new { model = "local/test", ompExecutablePath = @"C:\tools\omp.exe ", extraArguments = "--profile work" })), "Surrounding blanks restarted the engine.");
        Check(settings.Update(Obj(new { model = "local/test", ompExecutablePath = "  ", extraArguments = "" })) && settings.OmpExecutablePath == null && settings.ExtraArguments == null,
            "Blank launch settings were not reset to unset.");
        Check(!settings.Update(Obj(new { model = "local/test" })), "A blank launch setting differs from an absent one.");
        settings.AddAlwaysAllowed("scope:tool");
        Check(new VsCodePompSettings(temp.Root, new()).AlwaysAllowedPolicyKeys.Contains("scope:tool"), "Explicit grant was not persisted.");
        settings.AddAlwaysAllowed("scope:keep");
        await settings.RevokeAsync(new HashSet<string> { "scope:tool" }, default);
        var reloaded = new VsCodePompSettings(temp.Root, Obj(new { alwaysAllowedPolicyKeys = new[] { "workspace:unsafe" } }));
        Check(reloaded.AlwaysAllowedPolicyKeys.SequenceEqual(["scope:keep"]), "Revocation lost an unrelated grant or trusted a workspace setting.");
    }

    private static Task NestedSettingsAsync()
    {
        using var temp = new Sandbox();
        var settings = new VsCodePompSettings(temp.Root, Obj(new
        {
            editorContextLimits = new { selectedChars = 0, windowChars = 0, errors = 0, timeoutSeconds = 6 },
            dictation = new { model = "accurate", language = " KO " }
        }));
        Check(settings.EditorContextLimits is { SelectedChars: 0, WindowChars: 0, Errors: 0, WindowLines: 30 }
            && settings.EditorContextLimits.Timeout == TimeSpan.FromSeconds(6), "Ignored editor privacy limits or lost an omitted limit.");
        Check(settings.Dictation is { Model: DictationModel.Accurate, Language: "ko" }, "Speech settings were not applied.");
        settings.Update(Obj(new { editorContextLimits = new { windowLines = 5000 }, dictation = new { model = "fast" } }));
        Check(settings.EditorContextLimits is { WindowLines: 1000, SelectedChars: 2000 }
            && settings.Dictation is { Model: DictationModel.Fast, Language: null }, "Settings update skipped clamping or retained previous values.");
        return Task.CompletedTask;
    }

    private static async Task EmbeddingsAsync()
    {
        using var temp = new Sandbox();
        const string endpoint = "http://127.0.0.1:1234/embeddings";
        var settings = new VsCodePompSettings(temp.Root, new());
        settings.Update(Obj(new { embeddingConfiguration = new { enabled = true, endpoint, model = "local-model" } }));
        Check(settings.EmbeddingConfiguration is { Enabled: true, Endpoint: endpoint, Model: "local-model" }, "Ignored local embedding configuration.");
        settings.Update(Obj(new { language = "en", embeddingConfiguration = new { enabled = true, endpoint = "https://example.org", model = "other" } }));
        Check(settings.EmbeddingConfiguration.Endpoint == "https://example.org", "An address that only the code search refuses blocked every setting.");
        await Task.CompletedTask;
    }

    private static Task ShortcutsAsync()
    {
        using var temp = new Sandbox();
        var settings = new VsCodePompSettings(temp.Root, Obj(new { shortcuts = new { send = " ctrl+enter ", allow = "", openPomp = "alt+ctrl+p", inlineEdit = "", knowledgeTag = "Ctrl+/" } }));
        Check(settings.EditorShortcuts is { OpenPomp: "Ctrl+Alt+P", InlineEdit: "", KnowledgeTag: "Ctrl+/", RequestFiles: "Alt+Shift+L" }, "Editor shortcuts were not read from the settings.");
        Check(settings.Shortcuts is { Send: "Ctrl+Enter", Allow: "" }, "Lowercase send chord or explicit unbinding was lost.");
        return Task.CompletedTask;
    }

    private static Task LiveSettingsAsync()
    {
        using var temp = new Sandbox();
        var settings = new VsCodePompSettings(temp.Root, new());
        Check(!settings.Update(Obj(new { extendedContext = true })) && settings.ExtendedContext, "Extended context restarted running sessions.");
        Check(!settings.Update(Obj(new { extendedContext = true, modelRoles = new { task = "local/task" } }))
            && settings.ModelRoles["task"] == "local/task", "Role change restarted running sessions.");
        return Task.CompletedTask;
    }

    /// <summary>The chat's model choices, saved in VS Code user settings.</summary>
    private static VsCodePompSettings Models(Sandbox temp, JObject user)
    {
        VsCodePompSettings settings = null!;
        return settings = new(temp.Root, (JObject)user.DeepClone(), temp.Scope(new Peer { Respond = (method, request) =>
        {
            if (method != "vscode/settings.setModel") throw new InvalidOperationException(method);
            var key = request.Value<string>("key")!.Split('.');
            var target = key.Length == 1 ? user : user["modelRoles"] as JObject ?? (JObject)(user["modelRoles"] = new JObject());
            target[key[^1]] = request["value"];
            settings.Update((JObject)user.DeepClone());
            return Obj(new { ok = true });
        } }));
    }

    private static async Task RoleSettingsAsync()
    {
        using var temp = new Sandbox();
        var user = Obj(new { modelRoles = new { task = "local/old" } });
        var settings = Models(temp, user);
        await settings.SetModelRoleAsync("smol", "local/small", default);
        await settings.SetInlineModelAsync(" local/helper ", default);
        Check(settings.ModelRoles["smol"] == "local/small" && settings.ModelRoles["task"] == "local/old" && settings.InlineModel == "local/helper"
            && (string?)user["modelRoles"]?["smol"] == "local/small", "A model chosen in the chat did not reach the user settings.");
        Check(new VsCodePompSettings(temp.Root, new()).ModelRoles.Count == 0, "A chosen model stayed behind after the user setting was reset.");
    }

    private static async Task LegacyRolesAsync()
    {
        using var temp = new Sandbox();
        await File.WriteAllTextAsync(Path.Combine(temp.Root, "vscode-settings.json"),
            """{"modelRoles":{"smol":"local/small"},"source":{"modelRoles":null}}""");
        var settings = Models(temp, Obj(new { modelRoles = new { task = "local/task" } }));
        await settings.SetModelRoleAsync("plan", "local/plan", default);
        Check(settings.ModelRoles["smol"] == "local/small" && settings.ModelRoles["task"] == "local/task"
            && settings.ModelRoles["plan"] == "local/plan", "Lost a role when migrating an absent VS Code setting.");
        await settings.SetModelRoleAsync("smol", "local/new", default);
        Check(settings.ModelRoles["smol"] == "local/new", "An earlier local choice hid the new one.");
    }

    private static async Task GrantsAsync()
    {
        using var temp = new Sandbox();
        var first = new VsCodePompSettings(temp.Root, new());
        first.AddAlwaysAllowed("scope:revoked");
        var second = Models(temp, new());
        first.RemoveAlwaysAllowed("scope:revoked");
        Check(!second.AlwaysAllowedPolicyKeys.Contains("scope:revoked"), "An open window retained a revoked permission.");
        first.AddAlwaysAllowed("scope:keep");
        await second.SetInlineModelAsync("local/helper", default);
        Check(first.AlwaysAllowedPolicyKeys.SequenceEqual(["scope:keep"]), "An unrelated model save restored a revoked permission.");
        second.AddAlwaysAllowed("scope:other");
        await first.RevokeAsync(new HashSet<string> { "scope:other" }, default);
        var reloaded = new VsCodePompSettings(temp.Root, new());
        Check(reloaded.AlwaysAllowedPolicyKeys.SequenceEqual(["scope:keep"]) && second.InlineModel == "local/helper",
            "A stale settings write resurrected a grant or lost the model.");
    }

    private static async Task ApprovalSettingsAsync()
    {
        using var temp = new Sandbox();
        await File.WriteAllTextAsync(Path.Combine(temp.Root, "vscode-settings.json"),
            """{"approvalMode":"yolo","source":{"approvalMode":"alwaysAsk"}}""");
        VsCodePompSettings settings = null!;
        var peer = new Peer { Respond = (method, request) =>
        {
            if (method != "vscode/settings.setApprovalMode") throw new InvalidOperationException(method);
            if (request.Value<string>("mode") == "yolo") throw new IOException("User settings are read-only.");
            settings.Update(Obj(new { approvalMode = request.Value<string>("mode") }));
            return Obj(new { ok = true });
        } };
        settings = new VsCodePompSettings(temp.Root, Obj(new { approvalMode = "alwaysAsk" }), temp.Scope(peer));
        Check(settings.ApprovalMode == OmpApprovalMode.AlwaysAsk, "Legacy override superseded the explicit safe mode.");
        await settings.SetApprovalModeAsync(OmpApprovalMode.Write, default);
        Check(settings.ApprovalMode == OmpApprovalMode.Write, "Chat approval selection did not reach the user setting.");
        settings.Update(Obj(new { approvalMode = "alwaysAsk" }));
        await ThrowsAsync<IOException>(() => settings.SetApprovalModeAsync(OmpApprovalMode.Yolo, default));
        Check(settings.ApprovalMode == OmpApprovalMode.AlwaysAsk, "Failed save bypassed an explicit safe mode.");
        settings.Update(Obj(new { approvalMode = "write" }));
        settings.Update(new());
        Check(settings.ApprovalMode == OmpApprovalMode.AlwaysAsk, "Reset left a permissive mode active.");
    }

    private static async Task TrxAsync()
    {
        using var temp = new Sandbox();
        string path = Path.Combine(temp.Root, "run.trx");
        await File.WriteAllTextAsync(path, """
            <TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010"><Results>
              <UnitTestResult outcome="Passed" testName="ok"/><UnitTestResult outcome="NotExecuted" testName="skip"/>
              <UnitTestResult outcome="Failed" testName="failure" duration="00:00:00.025"><Output><ErrorInfo><Message>expected 2</Message></ErrorInfo></Output></UnitTestResult>
            </Results></TestRun>
            """);
        var results = new TestRunResult();
        VsCodeTestAdapter.ParseTrx(path, "project", results);
        Check(results is { Total: 3, Passed: 1, Failed: 1, Skipped: 1 } && results.Results.Any(r => r is { Message: "expected 2", DurationMs: 25 }), "Invalid TRX counts or failure details.");
    }

    private sealed class Peer : IJsonRpcPeer
    {
        public readonly List<(string Method, JObject Parameters)> Calls = new();
        public readonly List<(string Method, JObject Parameters)> Notifications = new();
        public Func<string, JObject, JToken?>? Respond { get; init; }
        public Task<JToken?> CallAsync(string method, JObject parameters, CancellationToken token, TimeSpan? timeout = null)
        {
            Calls.Add((method, parameters));
            return Task.FromResult(Respond?.Invoke(method, parameters));
        }
        public void Notify(string method, object parameters) => Notifications.Add((method, Obj(parameters)));
    }

    private sealed class Sandbox : IDisposable
    {
        public string Root { get; } = Directory.CreateTempSubdirectory("pomp-host-test-").FullName;
        public WorkspaceRpc Scope(Peer peer) => new(peer, Root, 3, default);
        public void Dispose()
        {
            foreach (var file in Directory.EnumerateFiles(Root, "*", SearchOption.AllDirectories))
                if (File.GetAttributes(file).HasFlag(FileAttributes.ReadOnly)) File.SetAttributes(file, FileAttributes.Normal);
            Directory.Delete(Root, recursive: true);
        }
    }
}
