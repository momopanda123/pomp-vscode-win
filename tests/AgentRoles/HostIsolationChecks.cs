using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Bridge;
using Pomp.Diagnostics;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Permissions;
using Pomp.Protocol;
using Pomp.Tools;

internal static class HostIsolationChecks
{
    private sealed class Host(string root, string data) : OfflineKnowledgeHost(root, data),
        IPompProfileEnvironment, IPompHostRuntimeInfo, IPompToolAllowlist
    {
        public string HostKind => "vscode";
        public string DiskEditPolicy => "deny";
        public string ProfileDirectory => Path.Combine(DataDirectory, "profile");
        public string UserTeamsDirectory => Path.Combine(ProfileDirectory, "custom-teams");
        public bool IsToolAllowed(string name) => name is HostToolNames.ReadBuffer or "pomp_settings";
        internal bool Disconnected;
        public override Task<IReadOnlyList<OpenDocumentInfo>> GetOpenDocumentsAsync(CancellationToken token) => Disconnected
            ? Task.FromException<IReadOnlyList<OpenDocumentInfo>>(new IOException("Editor disconnected")) : base.GetOpenDocumentsAsync(token);
    }

    private sealed class TaskHost(string root, string data) : OfflineKnowledgeHost(root, data), IVsAdapterFactory, ITestAdapter
    {
        ITestAdapter IVsAdapterFactory.Tests => this;
        public Task<TestListResult> ListTestsAsync(string? projectName, CancellationToken token) =>
            Task.FromResult(new TestListResult { TaskSelector = "runner:unit" });
        public Task<TestRunResult> RunTestsAsync(TestRunRequest request, CancellationToken token) =>
            throw new InvalidOperationException("Listing a selector ran the tests.");
    }

    private static void Check(bool value, string message)
    {
        if (!value) throw new InvalidOperationException(message);
    }

    internal static void Run(string parent)
    {
        var root = Directory.CreateDirectory(Path.Combine(parent, "host-workspace")).FullName;
        var host = new Host(root, Path.Combine(parent, "host-data"));
        ProfileTrust(root, host);
        UnbrandedHost(root, host.DataDirectory);
        Storage(root, host);
        History(parent);
        Engine(root, host);
        ProfileAndTools(root, host);
        Console.WriteLine("PASS: VS Code local state, shared knowledge lease, profile and tool isolation, external omp and control tools.");
    }

    internal static void History(string parent)
    {
        var root = Directory.CreateDirectory(Path.Combine(parent, "exchange")).FullName;
        var vs = ProjectData.SharedLocalFolder(root);
        var code = ProjectData.Prepare(root);
        var vsData = Path.Combine(parent, "vs-user");
        var codeData = Path.Combine(parent, "code-user");
        string Session(string dir, string id)
        {
            var folder = Directory.CreateDirectory(Path.Combine(dir, "sessions")).FullName;
            var path = Path.Combine(folder, "test_" + id + ".jsonl");
            File.WriteAllText(path, new JObject { ["type"] = "session", ["cwd"] = root, ["id"] = id }.ToString(Newtonsoft.Json.Formatting.None) + "\n");
            File.WriteAllText(Path.Combine(dir, "chat-tabs.json"), new JObject
            {
                ["selected"] = id, ["conversations"] = new JArray(new JObject
                {
                    ["sessionId"] = id, ["partner"] = new JObject { ["kind"] = "agent", ["id"] = "pomp" }, ["open"] = true
                })
            }.ToString());
            return path;
        }
        var a = Session(vs, "alpha");
        var b = Session(code, "beta");
        var imported = Path.Combine(code, "sessions", Path.GetFileName(a));
        var exported = Path.Combine(vs, "sessions", Path.GetFileName(b));
        var original = new AgentHookStore(vsData, root);
        var receiver = new AgentHookStore(codeData, root);
        var workflow = original.SaveWorkflow(new JObject { ["name"] = "Inspect", ["tasks"] = new JArray("review") }, null, null);
        original.Save(new AgentHookStore.Rule { Name = "Review", Enabled = true, Event = "schedule", Schedule = "* * * * *",
            Action = "workflow", TargetKind = "agent", TargetId = "reviewer", WorkflowId = workflow }, null, -1);
        File.WriteAllText(Path.Combine(vs, "terminal-jobs.json"), "private");
        var artifact = Directory.CreateDirectory(Path.ChangeExtension(a, null)!).FullName;
        File.WriteAllText(Path.Combine(artifact, "proof.txt"), "proof");
        var team = Directory.CreateDirectory(Path.Combine(vs, "team-messages")).FullName;
        var teamPath = TeamMessageJournal.FileName(root, "alpha");
        File.WriteAllText(Path.Combine(team, Path.GetFileName(teamPath)), "{\"text\":\"hello\"}\n");
        File.WriteAllText(Path.Combine(team, "unrelated.ndjson"), "private");
        var codeStore = new RecentSessionStore(codeData, root);
        codeStore.Remember("beta", b, "B");
        File.WriteAllText(Path.Combine(vs, "rule-sessions.json"), new JObject
        {
            ["selections"] = new JArray(
                new JObject { ["id"] = KnowledgeSelection.RowId("alpha"), ["sessionId"] = "alpha", ["excluded"] = new JArray("project:style") },
                new JObject { ["id"] = KnowledgeSelection.RowId("orphan"), ["sessionId"] = "orphan", ["excluded"] = new JArray("user:ignored") })
        }.ToString());
        new RuleSelection(codeData, root).Set("beta", "user:strict", false);
        void Sync() => ProjectHistory.Exchange(root, vsData, codeData);
        Sync();
        var tabs = new ConversationTabStore(codeData, NullPompLogger.Instance).Read(root);
        Check(tabs.Selected == "beta" && tabs.Conversations.Single(e => e.SessionId == "alpha").Partner.Id == "pomp"
            && tabs.Conversations.Count(e => e.Open && e.Slot == null) == 1, "Lost tab selection, partner or slot ownership.");
        Check(File.ReadAllText(imported) == File.ReadAllText(a) && File.ReadAllText(exported) == File.ReadAllText(b)
            && File.ReadAllText(Path.Combine(Path.ChangeExtension(imported, null)!, "proof.txt")) == "proof"
            && File.Exists(teamPath) && !File.Exists(Path.Combine(code, "team-messages", "unrelated.ndjson")), "Did not isolate and exchange journals and attachments.");
        var index = RecentSessionStore.Validate(JObject.Parse(File.ReadAllText(Path.Combine(vs, "recent-sessions.json"))), root);
        Check((string?)index.Single()!["path"] == exported && !File.Exists(Path.Combine(code, "terminal-jobs.json")), "Shared runtime state or foreign session path.");
        var codeRules = new RuleSelection(codeData, root);
        Check(codeRules.Get("alpha").Contains("project:style") && codeRules.Get("beta").Contains("user:strict") && codeRules.Get("orphan").Count == 0
            && JObject.Parse(File.ReadAllText(Path.Combine(vs, "rule-sessions.json")))["selections"]!.OfType<JObject>()
                .Single(row => (string?)row["sessionId"] == "beta")["excluded"]!.Values<string>().Contains("user:strict"),
            "Rule exclusions did not exchange for known sessions or leaked an orphan session.");
        Check(receiver.DirectWorkflowRun(workflow, 1).Name == "Inspect" && !receiver.List().Single().Enabled
            && original.List().Single().Enabled, "Workflow was lost or a schedule was activated across profiles.");
        File.AppendAllText(imported, "{\"type\":\"message\"}\n");
        Sync();
        Check(File.ReadAllText(imported) == File.ReadAllText(a) && ProjectHistory.Exchange(root, vsData, codeData) == 0,
            "Continued journal did not return to VS or the merge was not idempotent.");
        void Reject()
        {
            try { Sync(); }
            catch (Exception ex) when (ex is IOException or InvalidDataException or InvalidOperationException) { return; }
            throw new InvalidOperationException("Expected refusal of conflicting or unsafe history.");
        }
        using (File.Open(Path.Combine(vs, "workspace.json.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) Reject();
        var before = File.ReadAllText(a);
        File.AppendAllText(a, "{\"type\":\"left\"}\n");
        File.AppendAllText(imported, "{\"type\":\"right\"}\n");
        Reject();
        Check(File.ReadAllText(a).EndsWith("left\"}\n") && File.ReadAllText(imported).EndsWith("right\"}\n"), "Divergent branches overwritten.");
        File.WriteAllText(a, before);
        File.WriteAllText(imported, before);
        var outside = Directory.CreateDirectory(Path.Combine(parent, "outside")).FullName;
        var junction = Path.Combine(artifact, "linked");
        if (OperatingSystem.IsWindows())
        {
            // Directory junctions do not require SeCreateSymbolicLinkPrivilege.
            var start = new System.Diagnostics.ProcessStartInfo("cmd.exe", "/d /c mklink /J linked \"" + Path.GetRelativePath(artifact, outside) + "\"")
                { WorkingDirectory = artifact, UseShellExecute = false, CreateNoWindow = true };
            using var mklink = System.Diagnostics.Process.Start(start)!;
            Check(mklink.WaitForExit(5000) && mklink.ExitCode == 0, "Could not create the junction fixture.");
        }
        else Directory.CreateSymbolicLink(junction, outside);
        try { Reject(); }
        finally { Directory.Delete(junction); }
        File.WriteAllText(Path.Combine(vs, "sessions", "wrong.jsonl"), "{\"type\":\"session\",\"cwd\":\"other\",\"id\":\"wrong\"}\n");
        Reject();
        Check(!File.Exists(Path.Combine(code, "sessions", "wrong.jsonl")), "Foreign workspace session imported.");
        File.Delete(Path.Combine(vs, "sessions", "wrong.jsonl"));
        receiver.SaveWorkflow(new JObject { ["name"] = "Edited", ["tasks"] = new JArray("verify") }, workflow, 1);
        File.AppendAllText(a, "{\"type\":\"message\"}\n");
        Reject();
        Check(original.DirectWorkflowRun(workflow, 1).Name == "Inspect" && receiver.DirectWorkflowRun(workflow, 2).Name == "Edited"
            && File.ReadAllText(imported) == before, "A late conflict published a staged journal or replaced a workflow.");
        Console.WriteLine("PASS: two-way history, tabs, disabled imports, attachments, idempotence, locks, conflicts, linked directories and foreign roots.");
    }

    private static void ProfileTrust(string root, Host host)
    {
        var options = new PompSessionOptions { UserHome = Path.Combine(host.DataDirectory, "other-profile") };
        using var conversations = new PompConversationHost(new KnowledgeGuardChecks.Approver(), host, host,
            NullPompLogger.Instance, () => new CustomToolRegistry(), null, options);
        var context = Path.Combine(root, "AGENTS.md");
        var include = Path.Combine(Directory.CreateDirectory(host.ProfileDirectory).FullName, "included.md");
        File.WriteAllText(context, "@~/included.md");
        try
        {
            var file = Path.Combine(root, "source.cs");
            conversations.ActiveSession.RequireEditorRead(file, root);
            File.WriteAllText(include, "private");
            try { conversations.ActiveSession.RequireEditorRead(file, root); }
            catch (InvalidOperationException) { return; }
            throw new InvalidOperationException("Workspace trust missed an external include in the engine's isolated home.");
        }
        finally { File.Delete(context); }
    }

    private static void UnbrandedHost(string root, string data)
    {
        var environment = new TaskHost(root, data);
        var options = new PompSessionOptions { UserHome = Path.Combine(data, "test-home"), UserTeamsDirectory = Path.Combine(data, "test-teams") };
        var launch = new OmpLaunchOptions();
        var env = launch.Environment;
        env["POMP_HOST_KIND"] = "vscode";
        env["POMP_LOCAL_SUBDIR"] = "foreign";
        env["POMP_DISK_EDIT_POLICY"] = "guarded";
        env["POMP_USER_TEAMS_DIR"] = "inherited";
        EngineEnvironment.Apply(launch, environment, options);
        Check(string.IsNullOrEmpty(env["POMP_HOST_KIND"])
            && Path.Combine(ProjectData.SharedLocalFolder(root), env["POMP_LOCAL_SUBDIR"]) == ProjectData.LocalFolder(root)
            && env["POMP_USER_HOME"] == options.UserHome && env["POMP_USER_TEAMS_DIR"] == options.UserTeamsDirectory
            && env["POMP_DISK_EDIT_POLICY"] == "deny", "A host without runtime capabilities inherited a different host's engine profile.");

        var registry = new CustomToolRegistry();
        using var session = environment.Session(options, registry);
        Check(registry.TryGet("pomp_settings", out var tool), "The common settings query was not available.");
        var result = tool.ExecuteAsync(new HostToolInvocation("host", "help", "pomp_settings", new JObject()), default).GetAwaiter().GetResult();
        var settings = JObject.Parse(result.Content.Single().Text!);
        Check(settings["shortcuts"]?["chatWindow"]?["send"] != null && settings["shortcuts"]?["vsCode"] == null
            && settings["shortcuts"]?["editor"] == null && settings["shortcuts"]?["mouse"] == null,
            "The settings query advertised editor bindings and menus that the host does not provide.");

        var tests = HostToolCatalog.CreateDefault(environment, environment).Single(t => t.Definition.Name == HostToolNames.ManageTests);
        var list = new HostToolInvocation("host", "tests", HostToolNames.ManageTests, new JObject { ["action"] = "list" });
        var discovery = tests.ExecuteAsync(list, default).GetAwaiter().GetResult();
        Check((string?)discovery.Details?["project"] == "runner:unit", "Test discovery rewrote the host's opaque runner selector.");
    }

    private static void Storage(string root, Host host)
    {
        var shared = ProjectData.SharedLocalFolder(root);
        var local = ProjectData.Prepare(root);
        Check(ProjectData.IsLocalFolder(shared) && local == Path.Combine(shared, "vscode") && Directory.Exists(local)
            && File.ReadAllText(Path.Combine(shared, ".gitignore")) == "*\n", "State is not isolated below the ignored local folder.");
        var previous = Path.Combine(shared, ConversationTabStore.FileName);
        File.WriteAllText(previous, "other IDE");
        new ConversationTabStore(host.DataDirectory, NullPompLogger.Instance).Observe(root, "new-tab", new Pomp.Ui.ConversationPartnerPayload { Kind = "agent", Id = "pomp" });
        Check(File.ReadAllText(previous) == "other IDE" && File.Exists(Path.Combine(local, ConversationTabStore.FileName))
            && ProjectData.Sessions(root) == Path.Combine(local, "sessions"), "Tab history or sessions leaked into another IDE.");
        foreach (var folder in new[] { shared, local })
        {
            var file = Path.Combine(folder, "knowledge-sessions.json");
            Check(KnowledgeFileGuard.Protected(root, file, default) && KnowledgeFileGuard.Protected(root, new Uri(file).AbsoluteUri, default)
                && KnowledgeFileGuard.Protected(root, Path.Combine(folder, "sessions", "turn.jsonl"), default), "A local store or alias was editable.");
        }
        var project = KnowledgeStorageLayout.Project(host.DataDirectory, root);
        using var lease = project.Directory!.Lease();
        Check(lease.Name == Path.Combine(shared, KnowledgeStorageLayout.LockFileName), "Project knowledge lock is private to VS Code.");
        using var selection = KnowledgeStorageLayout.Sessions(host.DataDirectory, root).Current.Lease();
        Check(selection.Name == Path.Combine(local, "knowledge-sessions.json.lock"), "Local selection lock leaked into the shared directory.");
        try { using var competing = KnowledgeStorageLayout.Project(host.DataDirectory, root).Directory!.Lease(); }
        catch (InvalidOperationException) { return; }
        throw new InvalidOperationException("The shared knowledge lock did not exclude another writer.");
    }

    private static void Engine(string root, Host host)
    {
        string Omp(string folder)
        {
            var file = Path.Combine(Directory.CreateDirectory(folder).FullName, "omp.exe");
            File.WriteAllText(file, "omp");
            return file;
        }
        var installed = Omp(Path.Combine(host.DataDirectory, "installed"));
        var chosen = Omp(Path.Combine(host.DataDirectory, "chosen"));
        // What an earlier version shipped inside the extension.
        var bundled = Omp(Path.Combine(host.ExtensionDirectory, "omp"));
        OmpExecutableResolution Resolve(string? configured, string? path) =>
            new OmpExecutableResolver(null, key => key == "PATH" ? path : null).Resolve(configured);
        var found = Resolve(null, Path.GetDirectoryName(installed));
        Check(found.Path == installed && found.Source == "PATH", "The user's omp on PATH was not used: " + found.Path);
        found = Resolve(chosen, Path.GetDirectoryName(installed));
        Check(found.Path == chosen && found.Source == "settings", "The configured omp did not win over PATH: " + found.Path);
        found = Resolve(null, null);
        Check(!found.Found && !found.Searched.Contains(bundled, StringComparer.OrdinalIgnoreCase), "An engine left in the extension folder was searched: " + found.Path);

        var inner = new CustomToolRegistry();
        inner.Register(new AcpPermissions.WorkspaceBuffer(Path.Combine(root, "source.cs"), "prepopulated_tool"));
        var filtered = new AllowedToolRegistry(inner, host);
        filtered.Register(new AcpPermissions.WorkspaceBuffer(Path.Combine(root, "source.cs"), HostToolNames.ReadBuffer));
        filtered.Register(new AcpPermissions.WorkspaceBuffer(Path.Combine(root, "source.cs"), "late_tool"));
        foreach (var name in HostControlTools.NativeDefinitions(desktop: true).Select(tool => tool.Name).Append(HostControlTools.TeamMessage))
            Check(!host.IsToolAllowed(name) && !filtered.ExcludedFromSnapshot(name, "host"), "The allowlist removed a session control tool: " + name);
        foreach (var name in new[] { HostToolNames.EditBufferHashline, "prepopulated_tool", "late_tool" })
            Check(filtered.ExcludedFromSnapshot(name, null) && !filtered.TryGet(name, out _), "A disallowed registry tool stayed in the snapshot: " + name);
        Check(filtered.ExcludedFromSnapshot("stale_tool", "host") && !filtered.ExcludedFromSnapshot("bash", "builtin")
            && !filtered.ExcludedFromSnapshot(HostToolNames.ReadBuffer, "host") && filtered.GetDefinitions().Single().Name == HostToolNames.ReadBuffer,
            "The allowlist kept a stale host tool, or governed an engine tool or an allowed one.");

        // The user's own omp must not run in the user's own profile, nor inherit what this process was started with.
        var launch = new OmpLaunchOptions { ExecutablePath = installed };
        var env = launch.Environment;
        env["OMP_AGENT_DIR"] = env["PI_CODING_AGENT_DIR"] = env["POMP_DATA_DIR"] = root;
        env["POMP_HOST_TOOLS"] = "inherited";
        EngineEnvironment.Apply(launch, host, profile: "work");
        var agent = NativeMcpConfig.AgentDirectory(host.ProfileDirectory, "work");
        Check(launch.ExecutablePath == installed && env["OMP_AGENT_DIR"] == agent && env["PI_CODING_AGENT_DIR"] == agent
            && env["OMP_PROFILE"] == "work" && env["PI_PROFILE"] == "work" && env["POMP_DATA_DIR"] == Path.GetFullPath(host.DataDirectory)
            && env["POMP_HOST_TOOLS"] == "", "An external omp escaped the host's profile.");
    }

    private static void ProfileAndTools(string root, Host host)
    {
        var launch = new OmpLaunchOptions();
        var env = launch.Environment;
        env["PI_PROFILE"] = env["OMP_PROFILE"] = "personal";
        env["PI_CONFIG_DIR"] = env["PI_CODING_AGENT_DIR"] = root;
        EngineEnvironment.Apply(launch, host);
        var profile = host.ProfileDirectory;
        Check(env["POMP_USER_HOME"] == profile && env["POMP_USER_TEAMS_DIR"] == host.UserTeamsDirectory
            && !env.ContainsKey("HOME") && !env.ContainsKey("USERPROFILE")
            && Path.GetFullPath(Path.Combine(Environment.GetEnvironmentVariable("USERPROFILE")!, env["PI_CONFIG_DIR"])) == NativeMcpConfig.ConfigRoot(profile)
            && env["PI_CODING_AGENT_DIR"] == NativeMcpConfig.AgentDirectory(profile, null)
            && env["PI_PROFILE"] == "default" && env["OMP_PROFILE"] == "default" && env["POMP_LOCAL_SUBDIR"] == "vscode"
            && env["POMP_HOST_KIND"] == "vscode" && env["POMP_DISK_EDIT_POLICY"] == "deny", "An inherited engine profile or disk policy escaped isolation.");

        var registry = new CustomToolRegistry();
        foreach (var tool in HostToolCatalog.CreateDefault(host, host)) registry.Register(tool);
        using var session = new PompSession(new KnowledgeGuardChecks.Approver(), host, host, registry, NullPompLogger.Instance);
        Check(registry.GetDefinitions().Select(t => t.Name).SequenceEqual(new[] { HostToolNames.ReadBuffer, "pomp_settings" }),
            "Session or adapter tools bypassed the host allowlist.");
        var file = Path.Combine(root, "protected.txt");
        File.WriteAllText(file, "original");
        var supplied = new CustomToolRegistry();
        supplied.Register(new AcpPermissions.WorkspaceBuffer(file, HostToolNames.ReadBuffer));
        supplied.Register(new AcpPermissions.WorkspaceBuffer(file, HostToolNames.EditBufferHashline));
        var filtered = new AllowedToolRegistry(supplied, host);
        Check(filtered.GetDefinitions().Single().Name == HostToolNames.ReadBuffer && !filtered.TryGet(HostToolNames.EditBufferHashline, out _),
            "A prepopulated registry advertised a disallowed tool.");
        JObject? reply = null;
        using var dispatcher = new HostToolDispatcher(supplied, new AcpPermissions(), (frame, _) => { reply = frame; return Task.CompletedTask; }, allowlist: host);
        void Invoke(string tool) => dispatcher.HandleCallAsync(new HostToolCallFrame { Id = tool, ToolName = tool }).GetAwaiter().GetResult();
        Invoke(HostToolNames.ReadBuffer);
        Check((string?)reply?["result"]?["content"]?[0]?["text"] == "original", "An allowed read failed.");
        Invoke(HostToolNames.EditBufferHashline);
        Check((bool?)reply?["isError"] == true && File.ReadAllText(file) == "original", "A direct dispatch executed a blocked edit.");

        using var writer = new VsStateWriter(host, NullPompLogger.Instance);
        writer.SetDirectory(Path.Combine(host.DataDirectory, "state"));
        writer.WriteAsync(true, CancellationToken.None).GetAwaiter().GetResult();
        Check(File.Exists(writer.FilePath), "No editor snapshot was published.");
        host.Disconnected = true;
        writer.WriteAsync(false, CancellationToken.None).GetAwaiter().GetResult();
        Check(!File.Exists(writer.FilePath), "A failed editor query left an apparently fresh snapshot.");
    }
}
