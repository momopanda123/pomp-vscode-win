using System.Xml;
using System.Xml.Linq;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Diagnostics;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Ui;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

internal sealed class VsCodeAdapterFactory : IVsAdapterFactory, IProjectEventAdapters, IProjectEventSource,
    ICodeIndexAdapters, ICodeReviewAdapters, IIsolatedExecutionAdapters, IPompEditorStateSource,
    IWorkspaceSymbolSearch, IWorkSymbolResolver, IDisposable
{
    private readonly WorkspaceRpc _rpc;
    public WorkspaceRpc Rpc => _rpc;
    private readonly VsCodeSolutionAdapter _solution;
    private readonly VsCodeErrorListAdapter _errors;
    private readonly WorkspaceSource _source;

    public VsCodeAdapterFactory(WorkspaceRpc rpc, DotNetWorkspace dotnet, IPompLogger logger, Func<string> activeSession, HostEditorFiles? files = null)
    {
        _rpc = rpc;
        Editor = new VsCodeEditorAdapter(rpc, files);
        Bookmarks = new VsCodeBookmarkAdapter(rpc, activeSession);
        Buffers = new VsCodeTextBufferAdapter(rpc, logger, activeSession);
        _solution = new VsCodeSolutionAdapter(rpc, dotnet, Editor);
        _errors = new VsCodeErrorListAdapter(rpc);
        Tasks = new VsCodeTasks(rpc, dotnet);
        Build = new VsCodeBuildAdapter(rpc, Tasks);
        Output = new VsCodeOutputAdapter(rpc);
        Debugger = new VsCodeDebuggerAdapter(rpc);
        Git = new VsCodeGitAdapter(rpc);
        Tests = new VsCodeTestAdapter(rpc, dotnet, Tasks);
        _source = new WorkspaceSource(rpc, this);
        IsolatedRunner = new AppContainerRunner(rpc.Lifetime);
    }

    public IEditorAdapter Editor { get; }
    public VsCodeTextBufferAdapter Buffers { get; }
    public ITextBufferAdapter TextBuffers => Buffers;
    public ISolutionAdapter Solution => _solution;
    public IDebuggerAdapter Debugger { get; }
    public IBookmarkAdapter Bookmarks { get; }
    public IErrorListAdapter ErrorList => _errors;
    public VsCodeTasks Tasks { get; }
    public IBuildAdapter Build { get; }
    public IOutputWindowAdapter Output { get; }
    public IGitAdapter Git { get; }
    public ITestAdapter Tests { get; }
    public IProjectEventSource ProjectEvents => this;
    public ICodeWorkspaceSource CodeSource => _source;
    public ICodeReviewSource CodeReview => _source;
    public IIsolatedProcessRunner IsolatedRunner { get; }
    public event EventHandler<ProjectEvent>? Occurred;

    public async Task<List<WorkspaceFileEntry>?> FindSymbolsAsync(string root, string query, int limit, Func<Task> populateIndex, CancellationToken token)
    {
        _rpc.CheckRoot(root);
        // The workspace/document providers do not need the POMP index. The common
        // search path populates it only if VS Code has no confirmed native candidates.
        var hits = await _rpc.ReadAsync<List<WorkspaceFileEntry>>("symbols.find", new { query, limit }, token);
        if (hits == null) return null;

        var entries = new List<WorkspaceFileEntry>(Math.Min(hits.Count, limit));
        foreach (var hit in hits)
        {
            token.ThrowIfCancellationRequested();
            if (entries.Count == limit) break;
            if (hit == null || !Path.IsPathFullyQualified(hit.FullPath) || !_rpc.Guard.TryResolve(hit.FullPath, out var path, out _) ||
                string.IsNullOrWhiteSpace(hit.Symbol) || hit.Line is not > 0 || hit.Column is not > 0) continue;
            entries.Add(new WorkspaceFileEntry
            {
                FullPath = path, Path = _rpc.Guard.ToDisplayPath(path), Kind = "symbol",
                Symbol = hit.Symbol, Line = hit.Line, Column = hit.Column,
            });
        }
        return entries;
    }

    public async Task<IReadOnlyList<WorkRange>?> ResolveSymbolsAsync(string root, IReadOnlyList<ComposerPrefillFile> targets, string text, CancellationToken token)
    {
        _rpc.CheckRoot(root);
        token.ThrowIfCancellationRequested();
        if (targets.Count == 0) return Array.Empty<WorkRange>();
        var path = _rpc.Resolve(targets[0].FullPath);
        // Public VS Code symbol APIs do not identify a language server's active project.
        // Never claim a document-global symbol identity proves linked project membership.
        var ranges = new List<WorkRange>(targets.Count);
        foreach (var target in targets)
        {
            if (target.ProjectPath != null || target.Kind != "symbol" ||
                !StringComparer.OrdinalIgnoreCase.Equals(path, _rpc.Resolve(target.FullPath)) ||
                target.Range is not { SymbolId: not null, Fingerprint: not null } range) return null;
            ranges.Add(range);
        }
        var rebound = await _rpc.ReadAsync<WorkRange[]>("symbols.resolve",
            new { path, fingerprint = WorkRange.Hash(text), ranges }, token);
        if (rebound == null || rebound.Length != ranges.Count) return null;
        for (var i = 0; i < rebound.Length; i++)
        {
            var range = rebound[i];
            var previous = ranges[i];
            if (range == null || range.SymbolId != previous.SymbolId || range.SymbolKind != previous.SymbolKind ||
                range.Fingerprint != previous.Fingerprint || !range.TryResolve(text, out _, out _)) return null;
        }
        return rebound;
    }

    private sealed record ProjectLink(string Path, string Evidence);
    private sealed record DeclaredLinks(HashSet<string> References, bool IsTest, bool Incomplete);

    public async Task<object> ProjectRelationsAsync(string path, string direction, CancellationToken token, Action<string> requireRead)
    {
        path = _rpc.Resolve(path);
        if (!IsProjectDescriptor(path) || direction is not ("dependencies" or "tests"))
            throw JsonRpcException.Invalid("Select a .NET project and a supported relationship.");
        requireRead(path);
        var project = await ReadDeclaredLinksAsync(path, token);
        requireRead(path);

        const int limit = 80;
        var links = new List<ProjectLink>();
        var incomplete = project.Incomplete;
        if (direction == "dependencies")
        {
            foreach (var referenced in project.References)
            {
                token.ThrowIfCancellationRequested();
                if (links.Count == limit) { incomplete = true; break; }
                try { requireRead(referenced); }
                catch (InvalidOperationException) { incomplete = true; continue; }
                links.Add(new ProjectLink(referenced, "project-reference"));
            }
        }
        else
        {
            var candidates = await _rpc.CallAsync<string[]>("symbols.projects", new { limit = limit + 1 }, token);
            incomplete |= candidates.Length > limit;
            foreach (var batch in candidates.Take(limit).Chunk(4))
            {
                var found = await Task.WhenAll(batch.Select(async candidate =>
                {
                    token.ThrowIfCancellationRequested();
                    if (!Path.IsPathFullyQualified(candidate) || !_rpc.Guard.TryResolve(candidate, out var other, out _) ||
                        !IsProjectDescriptor(other) || StringComparer.OrdinalIgnoreCase.Equals(path, other)) return ((ProjectLink?)null, false);
                    try
                    {
                        requireRead(other);
                        var declared = await ReadDeclaredLinksAsync(other, token);
                        requireRead(other);
                        if (declared.IsTest && declared.References.Contains(path))
                            return (new ProjectLink(other, "test-reference"), declared.Incomplete);
                        var stem = Path.GetFileNameWithoutExtension(path);
                        var name = Path.GetFileNameWithoutExtension(other);
                        if (name.Equals(stem + ".Tests", StringComparison.OrdinalIgnoreCase) || name.Equals(stem + "Tests", StringComparison.OrdinalIgnoreCase) ||
                            name.Equals(stem + ".Test", StringComparison.OrdinalIgnoreCase))
                            return (new ProjectLink(other, "test-estimate"), declared.Incomplete);
                        return ((ProjectLink?)null, declared.Incomplete);
                    }
                    catch (Exception ex) when (ex is IOException or InvalidDataException or InvalidOperationException or XmlException)
                    {
                        return ((ProjectLink?)null, true);
                    }
                }));
                foreach (var (link, partial) in found)
                {
                    incomplete |= partial;
                    if (link != null) links.Add(link);
                }
            }
        }
        token.ThrowIfCancellationRequested();
        requireRead(path);
        return new { links, incomplete };
    }

    private static bool IsProjectDescriptor(string path) =>
        Path.GetExtension(path).ToLowerInvariant() is ".csproj" or ".vbproj" or ".fsproj";

    // Use the same live VS Code buffer source as work-target admission. Parse only explicit, literal
    // declarations: importing/evaluating an MSBuild project could run code and is never an implicit lookup.
    private async Task<DeclaredLinks> ReadDeclaredLinksAsync(string path, CancellationToken token)
    {
        const int maxCharacters = 256 * 1024;
        var info = new FileInfo(path);
        if (info.Exists && info.Length > maxCharacters * 4) throw new InvalidDataException("Project descriptor is too large.");
        var read = await Buffers.ReadSnapshotAsync(path, token);
        if (read == null || read.Value.Buffer.Text.Length > maxCharacters) throw new InvalidDataException("Project descriptor is unavailable.");
        using var xml = XmlReader.Create(new StringReader(read.Value.Buffer.Text), new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = maxCharacters,
        });
        var project = XElement.Load(xml);
        if (project.Name.LocalName != "Project") throw new InvalidDataException("Not an MSBuild project descriptor.");
        var ns = project.Name.Namespace;
        var incomplete = project.Attribute("Sdk") != null || project.Descendants().Any(element =>
            element.Attribute("Condition") != null || element.Name.LocalName is "Import" or "ImportGroup" or "Choose" or "Sdk" or "Target");
        var references = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var isTest = project.Elements(ns + "PropertyGroup").Where(group => group.Attribute("Condition") == null)
            .SelectMany(group => group.Elements(ns + "IsTestProject")).LastOrDefault(node => node.Attribute("Condition") == null) is { } marker &&
            marker.Value.Trim().Equals("true", StringComparison.OrdinalIgnoreCase);
        foreach (var group in project.Elements(ns + "ItemGroup"))
        {
            token.ThrowIfCancellationRequested();
            if (group.Attribute("Condition") != null) continue;
            foreach (var item in group.Elements())
            {
                if (item.Attribute("Condition") != null) continue;
                var include = (string?)item.Attribute("Include");
                if (item.Name == ns + "PackageReference" && StringComparer.OrdinalIgnoreCase.Equals(include, "Microsoft.NET.Test.Sdk"))
                    isTest = true;
                if (item.Name != ns + "ProjectReference") continue;
                if (string.IsNullOrWhiteSpace(include) || include.IndexOfAny(['*', '?', '$', '@', '%', ';']) >= 0 ||
                    Path.IsPathRooted(include) || item.Attribute("Exclude") != null || references.Count >= 256)
                {
                    incomplete = true;
                    continue;
                }
                try
                {
                    var candidate = Path.GetFullPath(include, Path.GetDirectoryName(path)!);
                    if (!_rpc.Guard.TryResolve(candidate, out var referenced, out _) || !IsProjectDescriptor(referenced) || !File.Exists(referenced))
                    {
                        incomplete = true;
                        continue;
                    }
                    if (!StringComparer.OrdinalIgnoreCase.Equals(path, referenced)) references.Add(referenced);
                }
                catch (Exception ex) when (ex is ArgumentException or NotSupportedException or IOException) { incomplete = true; }
            }
        }
        token.ThrowIfCancellationRequested();
        return new DeclaredLinks(references, isTest, incomplete);
    }

    public long RootGeneration => _rpc.Generation;
    public event Func<CancellationToken, Task>? EditorStateChanged;

    public async Task OnEventAsync(string kind, JObject payload, CancellationToken token)
    {
        switch (kind)
        {
            case "diagnosticsChanged": _errors.Invalidate(); break;
            case "activeEditorChanged":
            case "documentsChanged":
            case "fileSaved":
                _source.Invalidate();
                if (EditorStateChanged is { } changed)
                    await Task.WhenAll(changed.GetInvocationList().Cast<Func<CancellationToken, Task>>().Select(refresh => refresh(token)));
                if (kind != "fileSaved") break;
                var path = _rpc.Resolve(payload.Value<string>("path") ?? payload.Value<string>("filePath") ?? "");
                if (Path.GetExtension(path).ToLowerInvariant() is ".csproj" or ".sln" or ".slnx") _solution.Invalidate();
                Occurred?.Invoke(this, new ProjectEvent("onFileSave", _rpc.Root, path));
                break;
            case "buildFinished":
                _errors.Invalidate();
                Occurred?.Invoke(this, new ProjectEvent("onBuild", _rpc.Root, detail: payload.Value<string>("summary") ?? "", succeeded: payload.Value<bool?>("succeeded")));
                break;
            default: throw JsonRpcException.Invalid("Unknown VS Code event.");
        }
    }

    public void Dispose()
    {
        Occurred = null;
        EditorStateChanged = null;
        _source.Dispose();
    }
}
