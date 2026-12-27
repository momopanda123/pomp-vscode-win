using Newtonsoft.Json.Linq;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Hosting;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Tests;

internal static class UiRoutingTests
{
    public static async Task RunAsync()
    {
        var temp = Directory.CreateTempSubdirectory("pomp-routing-");
        try
        {
            var root = temp.CreateSubdirectory("workspace").FullName;
            var paths = new HostPaths(Path.Combine(temp.FullName, "bundled"), Path.Combine(temp.FullName, "data"),
                Path.Combine(temp.FullName, "profile"), "1.95.0");
            var files = new HostEditorFiles(paths);
            var peer = new Peer();
            var rpc = new WorkspaceRpc(peer, root, 1, default);
            var editor = new VsCodeEditorAdapter(rpc, files);
            var channel = new JsonRpcUiChannel(rpc, files);
            channel.SetAttached(true);
            if (!channel.Receive(new JObject { ["type"] = "ui/ready" })) throw new InvalidOperationException("Page not ready.");

            static string Write(string directory, string name)
            {
                Directory.CreateDirectory(directory);
                var path = Path.Combine(directory, name);
                File.WriteAllText(path, name);
                return path;
            }
            var agent = Path.Combine(paths.ProfileDirectory, ".omp", "agent");
            var exports = Path.Combine(paths.DataDirectory, "exports");
            var skills = Path.Combine(paths.ExtensionDirectory, "omp-extension", "catalog", "skills");
            var watchdog = Write(agent, "WATCHDOG.yaml");
            var history = Write(exports, "advisor-security-review-20260501-134501.md");
            var skill = Write(Path.Combine(skills, "vs-project"), "SKILL.md");
            bool Accept(string path, string scope = "user", string action = "open", string type = "advisors/command") =>
                channel.Receive(JObject.FromObject(new { type, payload = new { requestId = "r", path, scope, action } }));
            if (!Accept(watchdog) || !Accept(Write(root, "WATCHDOG.yml"), "project") || Accept(watchdog, "project") ||
                Accept(watchdog, action: "save") || Accept(watchdog, type: "preview/open") || Accept(history) || Accept(skill))
                throw new InvalidOperationException("WebUI paths must stay in the workspace except for the user advisor open command.");

            foreach (var path in new[] { watchdog, history, skill })
                if (!await editor.OpenDocumentAsync(path, null, default) || peer.Opened != path)
                    throw new InvalidOperationException("The editor did not receive the selected document: " + path);
            foreach (var path in new[] { Write(agent, "mcp.json"), Write(Path.Combine(agent, "other"), "WATCHDOG.yml"),
                Write(exports, "advisor-private.md"), Write(Path.Combine(skills, "vs-project"), "README.md"),
                Write(Path.Combine(skills, "vs-project", "other"), "SKILL.md") })
            {
                try { await editor.OpenDocumentAsync(path, null, default); }
                catch (ArgumentException) { continue; }
                throw new InvalidOperationException("Neighboring document escaped the editor guard: " + path);
            }

            bool AcceptText(int length) => channel.Receive(new JObject { ["type"] = "ui/log",
                ["payload"] = new JObject { ["message"] = new string('한', length) } });
            if (!AcceptText(1_400_000) || AcceptText(4_000_000))
                throw new InvalidOperationException("The compact UI envelope counts UTF-16 characters, including the JSON wrapper.");
        }
        finally { temp.Delete(recursive: true); }
    }

    private sealed class Peer : IJsonRpcPeer
    {
        public string? Opened { get; private set; }
        public Task<JToken?> CallAsync(string method, JObject parameters, CancellationToken token, TimeSpan? timeout = null)
        {
            if (method != "vscode/editor.openDocument") throw new InvalidOperationException(method);
            Opened = parameters.Value<string>("path");
            return Task.FromResult<JToken?>(new JObject { ["opened"] = true });
        }
        public void Notify(string method, object parameters) => throw new InvalidOperationException(method);
    }
}
