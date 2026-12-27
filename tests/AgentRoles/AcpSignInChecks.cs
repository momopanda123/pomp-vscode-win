using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Pomp.Bridge;
using Pomp.Diagnostics;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Tools;
using Pomp.Ui;

// dotnet run --project tests/AgentRoles -- --acp-sign-in. Real session and bridge; the engine ends as omp does without a model provider.
internal sealed class AcpSignInChecks : IUiChannel, IOmpProcessLauncher
{
    private const string Saved = "01a29af4-28f4-76e1-b7f7-a3131f0e0d6f";
    private readonly object gate = new object();
    private readonly List<string> requests = new List<string>();
    private readonly List<string> notices = new List<string>();
    private JObject? login;
    private bool cliMissing;
    public bool IsReady => true;
    public event EventHandler<UiMessage>? MessageReceived;

    public Task PostAsync(UiMessage message, CancellationToken cancellationToken = default)
    {
        if (message.Type == UiMessageTypes.SetupState) lock (gate) login = message.Payload?["login"] as JObject;
        if (message.Type == UiMessageTypes.ChatNotice) lock (gate) notices.Add(message.Payload?.ToString() ?? "");
        return Task.CompletedTask;
    }

    public IOmpProcess Start(OmpLaunchOptions options)
    {
        if (!options.Arguments.Contains("rpc-ui")) throw new InvalidOperationException("Only chat engines are available.");
        var engine = new AcpUltraChecks.Peer(_ => null) { StandardError = new MemoryStream(Encoding.UTF8.GetBytes("No default model selected. Use /login.\n")) };
        engine.Kill();
        return engine;
    }

    private sealed class Cli(AcpSignInChecks owner) : IOmpProcessLauncher
    {
        public IOmpProcess Start(OmpLaunchOptions options)
        {
            if (owner.cliMissing) throw new FileNotFoundException("agy.exe");
            string model = "alpha", thinking = "Low";
            return new AcpUltraChecks.Peer(request =>
            {
                var method = (string)request["method"]!;
                lock (owner.gate) owner.requests.Add(method);
                var response = new JObject { ["jsonrpc"] = "2.0", ["id"] = request["id"] };
                if (method == "initialize")
                {
                    response["result"] = JObject.Parse("{protocolVersion:1,agentInfo:{version:'1.5.30'},agentCapabilities:{}}");
                    return response;
                }
                if (method == "session/set_config_option")
                {
                    var value = (string)request["params"]!["value"]!;
                    if ((string?)request["params"]!["configId"] == "model") model = value; else thinking = value;
                }
                else if (method != "session/new") throw new InvalidOperationException(request.ToString());
                response["result"] = new JObject { ["sessionId"] = "signed-in", ["configOptions"] = AcpUltraChecks.Configuration(model, thinking) };
                return response;
            });
        }
    }

    private static void Check(bool ok, string message)
    {
        if (!ok) throw new InvalidOperationException(message);
    }

    private JObject SignIn()
    {
        lock (gate) login = null;
        MessageReceived?.Invoke(this, new UiMessage(UiMessageTypes.SetupCommand, new JObject {
            ["requestId"] = Guid.NewGuid().ToString("N"), ["action"] = "login", ["provider"] = AcpCatalog.Provider }));
        JObject? Settled() { lock (gate) return (string?)login?["state"] is "succeeded" or "failed" ? login : null; }
        Check(SpinWait.SpinUntil(() => Settled() != null, TimeSpan.FromSeconds(30)), "The sign-in did not finish: " + login);
        return Settled()!;
    }

    private static void Case(string root, string? id, bool journal, Action<PompSession, AcpSignInChecks, string> verify)
    {
        var workspace = Directory.CreateDirectory(Path.Combine(root, "work")).FullName;
        var env = new OfflineKnowledgeHost(workspace, Path.Combine(root, "data"));
        var partner = new ConversationPartnerPayload { Kind = "agent", Id = "pomp" };
        var tabs = new ConversationTabStore(env.DataDirectory, NullPompLogger.Instance);
        if (id != null) tabs.Observe(workspace, id, partner);
        if (journal)
        {
            var sessions = Directory.CreateDirectory(Path.Combine(ProjectData.LocalFolder(workspace), "sessions")).FullName;
            File.WriteAllText(Path.Combine(sessions, "2026-12-22T00-00-00-000Z_" + id + ".jsonl"),
                new JObject { ["type"] = "session", ["id"] = id, ["cwd"] = workspace }.ToString(Formatting.None) + "\n");
        }
        var page = new AcpSignInChecks();
        var options = new PompSessionOptions { UserHome = root, UserTeamsDirectory = Path.Combine(root, "teams"), AntigravityCliLocator = () => "offline", AcpLauncher = new Cli(page),
            Resolver = new OmpExecutableResolver(path => path == Path.Combine(root, "omp.exe"), key => key == "PATH" ? root : null) };
        using var session = new PompSession(new KnowledgeGuardChecks.Approver(), env, env, new CustomToolRegistry(), NullPompLogger.Instance, page, options);
        // As the host restores the selected tab: the saved id, without looking for its file.
        session.InitializeConversation(workspace, id, null, partner);
        session.AttachUi(page);
        try { session.EnsureStartedAsync(CancellationToken.None).GetAwaiter().GetResult(); }
        catch (OmpBridgeException) { }
        Check(session.Bridge.State == BridgeState.Failed, "The engine must have no model provider: " + session.Bridge.State);
        verify(session, page, workspace);
    }

    internal static void Run(string root)
    {
        void Connected(PompSession session, AcpSignInChecks page, string workspace)
        {
            var state = page.SignIn();
            Check((string?)state["state"] == "succeeded", "Sign-in failed: " + state);
            Check(session.IsAcp && session.ConversationId == "acp:signed-in", "The tab did not become the Antigravity conversation: " + session.ConversationId);
            var open = JObject.Parse(File.ReadAllText(Path.Combine(ProjectData.LocalFolder(workspace), "chat-tabs.json")))["conversations"]!.Where(row => (bool?)row["open"] == true).ToList();
            Check(open.Count == 1 && (string?)open[0]["sessionId"] == "acp:signed-in" && (string?)open[0]["partner"]?["id"] == "pomp", "The restored tab was not replaced in place: " + string.Join(",", open));
        }

        Case(Path.Combine(root, "empty"), null, false, Connected);
        // A tab that never got a message has an id but no file.
        Case(Path.Combine(root, "unsaved"), Saved, false, Connected);
        Case(Path.Combine(root, "retry"), Saved, false, (session, page, workspace) =>
        {
            page.cliMissing = true;
            Check((string?)page.SignIn()["state"] == "failed", "A missing CLI must fail the sign-in.");
            Check(!session.IsAcp && session.JournalOwner.Id == Saved, "A failed sign-in took the tab from the other providers: " + session.JournalOwner.Id);
            page.cliMissing = false;
            Connected(session, page, workspace);
        });
        Case(Path.Combine(root, "saved"), Saved, true, (session, page, workspace) =>
        {
            var file = Directory.GetFiles(Path.Combine(ProjectData.LocalFolder(workspace), "sessions")).Single();
            var before = File.ReadAllText(file);
            Connected(session, page, workspace);
            Check(File.ReadAllText(file) == before, "The previous conversation's file changed.");
            lock (page.gate) Check(!page.requests.Contains("session/prompt") && page.notices.Any(text => text.Contains("기록") || text.Contains("History")), "The previous conversation was not mentioned.");
        });
        Console.WriteLine("PASS: Antigravity sign-in without a model provider: a new tab, a restored empty tab, a retry after a failure, and a saved conversation that stays in the history.");
    }
}
