using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Pomp.Bridge;
using Pomp.Diagnostics;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Protocol;
using Pomp.Tools;
using Pomp.Ui;

// Run in a fresh process for each visit. The driver supplies a disposable workspace and two private profiles.
Console.OutputEncoding = new System.Text.UTF8Encoding(false);
var root = Directory.GetCurrentDirectory();
var data = Environment.GetEnvironmentVariable("POMP_DATA_DIR")!;
var operation = args[0];
#if !UPSTREAM
if (operation == "exchange")
{
    try { Console.WriteLine(ProjectHistory.Exchange(root, args[1], data)); }
    catch (InvalidDataException ex) { Console.Error.WriteLine(ex.Message); return 2; }
    return 0;
}
#endif
var logger = NullPompLogger.Instance;
await WorkspaceOrigin.ReconcileAsync(root, null, logger, CancellationToken.None);
var recent = new RecentSessionStore(data, root);
var tabs = new ConversationTabStore(data, logger);
var partner = new ConversationPartnerPayload { Kind = "agent", Id = "pomp" };
var snapshot = tabs.PrepareWorkspace(root, partner, _ => true);
var id = snapshot.Selected;
string? path = null;
if (operation != "create")
{
    var tab = snapshot.Conversations.Single(row => row.Open && row.SessionId == id);
    Require(tab.Partner.Kind == partner.Kind && tab.Partner.Id == partner.Id, "Wrong conversation partner");
    path = recent.FindConversationFile(id!) ?? throw new InvalidDataException("Saved tab lost its journal");
    var row = recent.List()["entries"]!.Single(entry => (string?)entry["sessionId"] == id);
    var handle = (string)row["id"]!;
    var index = JObject.Parse(File.ReadAllText(ProjectData.File(root, "recent-sessions.json")));
    var remembered = RecentSessionStore.Validate(index, root).Single(entry => (string?)entry["sessionId"] == id);
    Require((string?)remembered["path"] == path && (string?)remembered["id"] == handle, "Lost the local history reference");
    Require(recent.ResolveForOpen(root, handle, null) == (id, path) && Path.GetDirectoryName(path) == ProjectData.Sessions(root),
        "Recovery or history list opened a foreign path");
    if (operation == "rename") { Console.WriteLine(recent.RenameOffline(path, id!, args[1])); return 0; }
    if (operation == "read")
    {
        Console.WriteLine(JsonConvert.SerializeObject(new { id, path, title = (string?)row["title"], messages = recent.Preview(handle)["messages"] }));
        return 0;
    }
}

var launch = new OmpLaunchOptions { ExecutablePath = args[1], WorkingDirectory = data };
foreach (var arg in OmpLaunchArguments.Build(root, Path.Combine(data, "config.yml"), false,
    ["-e", args[2]], "local-proof/test-model", null,
    ["--offline", "--no-rules", "--no-skills", "--no-context-files", "--no-title", "--tools", "read"], ProjectData.Sessions(root)))
    launch.Arguments.Add(arg);
using var engine = new OmpProcessBridge(() => launch, new SystemOmpProcessLauncher(), new CustomToolRegistry(), logger);
using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
var completed = new TaskCompletionSource<PromptResultFrame>(TaskCreationOptions.RunContinuationsAsynchronously);
engine.FrameReceived += (_, evt) =>
{
    if (evt.Frame.Type == OmpFrameTypes.PromptResult) completed.TrySetResult(evt.Frame.As<PromptResultFrame>());
};
engine.DiagnosticReceived += (_, line) => Console.Error.WriteLine(line);
async Task<JToken?> Send(JObject command)
{
    var response = await engine.SendCommandAsync(command, null, timeout.Token);
    Require(response.Success, response.Command + ": " + response.Error);
    return response.Data;
}
await engine.StartAsync(timeout.Token);
if (path != null)
{
    await Send(new JObject { ["type"] = "switch_session", ["sessionPath"] = path });
    var restored = await Send(OmpCommands.GetState());
    Require((string?)restored?["sessionId"] == id && (string?)restored?["sessionFile"] == path, "omp restored another session");
}
var branch = new ChatMessageBranch((JObject)(await Send(new JObject { ["type"] = "get_entries" }))!);
await Send(OmpCommands.Prompt(args[3]));
var result = await completed.Task.WaitAsync(timeout.Token);
Require(result.Status == "completed", result.Error?.Message ?? result.Status);
if (args.Length > 4) await Send(new JObject { ["type"] = "set_session_name", ["name"] = args[4] });
var state = (await Send(OmpCommands.GetState()))!;
var sessionId = (string)state["sessionId"]!;
var file = (string)state["sessionFile"]!;
Require(path == null || (sessionId == id && file == path), "Continuation forked the requested session");
Require(recent.Remember(sessionId, file, (string?)state["sessionName"] ?? ""), "Could not remember the session");
tabs.Observe(root, sessionId, partner);
tabs.Select(root, sessionId, requireOpenRow: true);
await engine.StopAsync(false, CancellationToken.None);
Console.WriteLine(JsonConvert.SerializeObject(new { id = sessionId, path = file, restored = branch.Messages() }));
return 0;

static void Require(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
}
