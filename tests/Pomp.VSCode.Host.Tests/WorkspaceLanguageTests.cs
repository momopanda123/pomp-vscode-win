using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Diagnostics;
using Pomp.Features;
using Pomp.Json;
using Pomp.Tools;
using Pomp.VSCode.Host.Adapters;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Tests;

internal static class WorkspaceLanguageTests
{
    private const string Live = "def live_override():\n    return 123";

    public static async Task RunAsync()
    {
        var root = Directory.CreateTempSubdirectory("pomp-languages-").FullName;
        try
        {
            var peer = new Peer(root);
            var rpc = new WorkspaceRpc(peer, root, 8, default);
            using var adapters = new VsCodeAdapterFactory(rpc, new DotNetWorkspace(rpc), NullPompLogger.Instance, () => "s1");
            var source = adapters.CodeSource;
            peer.Add("BUILD", "python", "def build_task():\n    return 1");
            peer.Add("override.cs", "python", "class Disk {}", open: true);
            peer.Add("commands.acme", "acme-custom", "customUniqueAction");
            peer.Add("native.ixx", "", "export module Native;");
            peer.Add("module.vb", "", "Module Sample\nEnd Module");
            peer.Add(".env.local", "python", "private_value");
            peer.Add(".PoMp/local/a.py", "python", "private_value");
            peer.Add("node_modules/pkg/main.js", "javascript", "private_value");
            peer.Add("binary.acme", "acme-custom", "binary\0data");
            peer.Add("plain.cs", "plaintext", "class NotSource {}");
            peer.Add("generated.acme", "acme-custom", new string('x', 150_000) + "\nkeepAfterHugeLine");
            var snapshot = await source.CaptureAsync(root, default);
            var files = snapshot.Chunks.ToDictionary(chunk => chunk.Path);
            if (!files["BUILD"].Symbol.Contains("build_task") || !files["override.cs"].Symbol.Contains("live_override") || files["override.cs"].Text != Live)
                throw new InvalidOperationException("An association or unsaved language override did not select the live Python declaration scanner.");
            var live = files["override.cs"];
            var declaration = SourceDeclarations.Find(live.Path, live.Text, live.LanguageId)!.Single();
            if (!live.Text.AsSpan(declaration.NameStart, declaration.NameLength).SequenceEqual("live_override") ||
                !live.Text.AsSpan(declaration.Start, declaration.HeaderLength).Contains("live_override", StringComparison.Ordinal))
                throw new InvalidOperationException("An editor language override lost the live declaration's name or header span.");
            if (files["commands.acme"].LanguageId != "acme-custom" || !files.ContainsKey("native.ixx") ||
                !files.ContainsKey("module.vb") || files.Count != 6)
                throw new InvalidOperationException("A custom/native language was lost or a private, binary, or excluded file was indexed.");
            var index = new CodeIndex(snapshot);
            if (index.Search("keepAfterHugeLine").First().Chunk.StartLine != 2 || index.Search("customUniqueAction").First().Chunk.Path != "commands.acme")
                throw new InvalidOperationException("A generated line disrupted search or changed the cited line number.");
            var review = await adapters.CodeReview.ReviewAsync(root, "override.cs", default);
            var finding = review.Findings.Single();
            if (finding.Evidence != "    return 123" || finding.SourceHash != ContentHash.Compute(Live))
                throw new InvalidOperationException("A non-native review did not use the unsaved diagnostic evidence.");
            if (await adapters.CodeReview.VerifyEvidenceAsync(root, ".env.local", ContentHash.Compute("private_value"), 1, "private_value", default))
                throw new InvalidOperationException("An excluded file was accepted as review evidence.");
        }
        finally { Directory.Delete(root, recursive: true); }
    }

    private sealed class Peer(string root) : IJsonRpcPeer
    {
        private readonly JArray files = new();
        public void Add(string relative, string languageId, string text, bool open = false)
        {
            var path = Path.GetFullPath(relative, root);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, text);
            files.Add(PompJson.ToJObject(new { path, languageId, open }));
        }

        public Task<JToken?> CallAsync(string method, JObject parameters, CancellationToken token, TimeSpan? timeout = null)
        {
            var path = Path.Combine(root, "override.cs");
            if (parameters.Value<long>("rootGeneration") != 8) throw new InvalidOperationException("Unscoped language request.");
            return Task.FromResult<JToken?>(method switch
            {
                "vscode/languages.sources" => new JObject { ["files"] = files, ["limited"] = false },
                "vscode/buffers.read" when parameters.Value<string>("path") == path => PompJson.ToJObject(new { path, uri = new Uri(path).AbsoluteUri,
                    languageId = "python", documentVersion = 7, rootGeneration = 8, text = Live, contentHash = ContentHash.Compute(Live), isDirty = true }),
                "vscode/diagnostics.read" => new JArray(PompJson.ToJObject(new { file = path, description = "diagnostic", line = 2 }),
                    PompJson.ToJObject(new { file = Path.Combine(root, "BUILD"), description = "unrelated", line = 1 })),
                _ => throw new InvalidOperationException("Unexpected editor read: " + method),
            });
        }
        public void Notify(string method, object parameters) => throw new InvalidOperationException("Unexpected notification: " + method);
    }
}
