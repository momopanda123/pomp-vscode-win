using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Tools;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

internal sealed class VsCodeSolutionAdapter(WorkspaceRpc rpc, DotNetWorkspace workspace, IEditorAdapter editor) :
    ISolutionAdapter, IProjectFilePreparationAdapter, IProjectItemChangePreparationAdapter, IPackageManagementAdapter, IPackageChangePreparationAdapter
{
    private readonly SemaphoreSlim _writes = new(1, 1);
    public event EventHandler? SolutionChanged;
    public void Invalidate() => SolutionChanged?.Invoke(this, EventArgs.Empty);
    public async Task<SolutionInfo?> GetSolutionLocationAsync(CancellationToken token)
    {
        var result = await rpc.ReadAsync<SolutionInfo>("solution.getInfo", new { locationOnly = true }, token);
        if (result != null) { rpc.CheckRoot(result.RootDirectory); result.Projects.Clear(); }
        return result;
    }

    public async Task<SolutionInfo?> GetSolutionInfoAsync(CancellationToken token)
    {
        var info = await rpc.ReadAsync<SolutionInfo>("solution.getInfo", new { locationOnly = false }, token);
        if (info == null) return null;
        rpc.CheckRoot(info.RootDirectory);
        var paths = workspace.Paths();
        var solutions = paths.Where(p => !DotNetWorkspace.IsProject(p)).ToArray();
        if (solutions.Length == 1) info.SolutionPath = solutions[0];
        foreach (var path in paths.Where(DotNetWorkspace.IsProject))
        {
            if (info.Projects.Any(p => StringComparer.OrdinalIgnoreCase.Equals(p.Path, path))) continue;
            info.Projects.Add(new ProjectInfo { Name = Path.GetFileNameWithoutExtension(path), Path = path, Kind = "C#" });
        }
        return info;
    }

    public async Task<IReadOnlyList<SolutionNode>> QueryAsync(SolutionQuery query, CancellationToken token) =>
        await rpc.CallAsync<SolutionNode[]>("solution.query", new { query = new { rootPath = rpc.Root, query.Pattern, maxDepth = query.Depth, query.MaxResults, includeFiles = true } }, token);

    public async Task<IReadOnlyDictionary<string, string?>> GetMsBuildPropertiesAsync(string projectName, IReadOnlyList<string> propertyNames, CancellationToken token)
    {
        if (propertyNames.Count is 0 or > 50 || propertyNames.Any(name => !Regex.IsMatch(name, @"\A[A-Za-z_][A-Za-z_0-9]{0,127}\z")))
            throw new ArgumentException("Expected 1–50 MSBuild property identifiers.");
        var project = workspace.Select(projectName);
        var result = (await workspace.Cli.RunAsync("dotnet", ["msbuild", project, "-nologo", "-getProperty:" + string.Join(',', propertyNames)], token)).RequireSuccess();
        if (propertyNames.Count == 1) return new Dictionary<string, string?> { [propertyNames[0]] = result.TrimEnd('\r', '\n') };
        var props = JObject.Parse(result)["Properties"] as JObject ?? throw new InvalidDataException("MSBuild did not return properties.");
        return propertyNames.ToDictionary(name => name, name => props.Value<string>(name), StringComparer.OrdinalIgnoreCase);
    }

    public async Task<IReadOnlyList<PackageInfo>> ListPackagesAsync(string? projectName, CancellationToken token)
    {
        if (projectName != null)
        {
            var named = new List<PackageInfo>();
            foreach (var project in workspace.Targets(projectName, tests: false)) named.AddRange(await ReadPackagesAsync(project, token));
            return Distinct(named);
        }
        // Not Targets: it refuses every project when one of them is unreadable.
        var projects = workspace.Paths().Where(DotNetWorkspace.IsProject).ToArray();
        if (projects.Length == 0) throw new NotSupportedException(DotNetWorkspace.Unsupported);
        var packages = new List<PackageInfo>();
        foreach (var project in projects)
        {
            token.ThrowIfCancellationRequested();
            try { packages.AddRange(await ReadPackagesAsync(workspace.Verify(project), token)); }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                packages.Add(new() { Project = Path.GetFileNameWithoutExtension(project), Error = ex.Message });
            }
        }
        return Distinct(packages);

        static PackageInfo[] Distinct(IEnumerable<PackageInfo> rows) => rows.DistinctBy(p => (p.Project, p.Id, p.Version, p.Error)).ToArray();
    }

    private async Task<PackageInfo[]> ReadPackagesAsync(string project, CancellationToken token)
    {
        var text = (await workspace.Cli.RunAsync("dotnet", ["list", project, "package", "--format", "json", "--no-restore"], token)).RequireSuccess();
        return JObject.Parse(text).SelectTokens("projects[*].frameworks[*].topLevelPackages[*]")
            .Select(row => new PackageInfo { Project = Path.GetFileNameWithoutExtension(project), Id = row.Value<string>("id")!, Version = row.Value<string>("resolvedVersion") }).ToArray();
    }

    private static async Task<string> FingerprintAsync(string path, CancellationToken token)
    {
        using var file = File.OpenRead(path);
        return Convert.ToHexString(await SHA256.HashDataAsync(file, token)) + ":" + File.GetLastWriteTimeUtc(path).Ticks;
    }

    private async Task RequireClosedAsync(string path, CancellationToken token)
    {
        if ((await editor.GetOpenDocumentsAsync(token)).Any(doc => StringComparer.OrdinalIgnoreCase.Equals(doc.Path, path)))
            throw new InvalidOperationException("Close the document before changing its file or project on disk: " + path);
    }

    private static void RequireNewPath(string path)
    {
        if (Path.Exists(path)) throw new IOException("Destination already exists: " + path);
    }

    public async Task<IPreparedProjectFile> PrepareAddFileAsync(string projectName, string relativePath, string? initialContent, CancellationToken token)
    {
        if (Path.IsPathRooted(relativePath)) throw new ArgumentException("Expected a project-relative path.");
        var project = workspace.Select(projectName);
        var path = rpc.Resolve(new PathGuard(Path.GetDirectoryName(project)!).Resolve(relativePath));
        RequireNewPath(path);
        RequireSdkItems(project, path);
        return new FilePlan(this, project, await FingerprintAsync(project, token), path, initialContent ?? "", null, null);
    }

    public async Task<IPreparedProjectItemChange> PrepareRenameFileAsync(string path, string newFileName, CancellationToken token)
    {
        if (Path.GetFileName(newFileName) != newFileName || string.IsNullOrWhiteSpace(newFileName)) throw new ArgumentException("Expected a plain file name.");
        path = rpc.Resolve(path);
        var destination = rpc.Resolve(Path.Combine(Path.GetDirectoryName(path)!, newFileName));
        RequireNewPath(destination);
        var projects = workspace.Paths().Where(p => DotNetWorkspace.IsProject(p) && new PathGuard(Path.GetDirectoryName(p)!).IsInsideRoot(path)).ToArray();
        if (projects.Length != 1) throw new InvalidOperationException("The item must belong to exactly one project.");
        var project = workspace.Verify(projects[0]);
        RequireSdkItems(project, path);
        RequireSdkItems(project, destination);
        await RequireClosedAsync(path, token);
        return new FilePlan(this, project, await FingerprintAsync(project, token), path, "", destination, await FingerprintAsync(path, token));
    }

    private static void RequireSdkItems(string project, string path)
    {
        var xml = DotNetWorkspace.ReadProject(project);
        if (xml.Attribute("Sdk") == null || Path.GetExtension(path).ToLowerInvariant() is ".csproj" or ".sln" or ".slnx" or ".props" or ".targets" ||
            xml.Descendants().Any(e => e.Name.LocalName is "EnableDefaultItems" or "EnableDefaultCompileItems" && e.Value.Equals("false", StringComparison.OrdinalIgnoreCase)))
            throw new NotSupportedException("Only implicit items of SDK-style .NET projects are supported. Explicit project registration is not a file creation operation.");
    }

    private async Task<bool> IsIncludedAsync(string project, string path, CancellationToken token)
    {
        var output = (await workspace.Cli.RunAsync("dotnet", ["msbuild", workspace.Verify(project), "-nologo", "-getItem:Compile,None,Content,EmbeddedResource,Page,Resource"], token, 16 * 1024 * 1024)).RequireSuccess();
        return JObject.Parse(output).SelectTokens("Items.*[*].FullPath").Any(p => StringComparer.OrdinalIgnoreCase.Equals((string?)p, path));
    }

    private sealed class FilePlan(VsCodeSolutionAdapter owner, string project, string fingerprint, string path, string content, string? destination, string? original)
        : IPreparedProjectFile, IPreparedProjectItemChange
    {
        private int _used;
        public string ProjectName => System.IO.Path.GetFileNameWithoutExtension(project);
        public string ProjectPath => project;
        public string Path => path;
        public string Content => content;
        public string? NewPath => destination;
        public bool DeletesFile => false;
        public void Dispose() => Interlocked.Exchange(ref _used, 1);
        public Task<ProjectItemResult> CommitAsync(CancellationToken token)
        {
            if (Interlocked.Exchange(ref _used, 1) != 0) throw new InvalidOperationException("This file approval was already consumed.");
            return owner.ApplyFileAsync(this, fingerprint, original, token);
        }
    }

    private async Task<ProjectItemResult> ApplyFileAsync(FilePlan plan, string fingerprint, string? original, CancellationToken token)
    {
        await _writes.WaitAsync(token);
        try
        {
            var project = workspace.Verify(plan.ProjectPath);
            var source = rpc.Resolve(plan.Path);
            var target = rpc.Resolve(plan.NewPath ?? source);
            if (plan.NewPath != null && !await IsIncludedAsync(project, source, token)) throw new InvalidOperationException("Source is not an evaluated project item.");
            await RequireClosedAsync(target, token);
            if (plan.NewPath != null) await RequireClosedAsync(source, token);
            if (fingerprint != await FingerprintAsync(project, token) || original != null && original != await FingerprintAsync(source, token))
                throw new InvalidOperationException("The project or file changed after approval.");
            rpc.Lifetime.ThrowIfCancellationRequested();
            RequireNewPath(target);
            if (plan.NewPath != null) File.Move(source, target);
            else
            {
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                await using var file = new FileStream(rpc.Resolve(target), FileMode.CreateNew, FileAccess.Write, FileShare.None);
                await file.WriteAsync(Encoding.UTF8.GetBytes(plan.Content), token);
            }
            // Never claim project registration based solely on a successful filesystem operation.
            var included = await IsIncludedAsync(project, target, token);
            return new() { Succeeded = included, Path = target, Error = included ? null : "File changed on disk, but was not included by the project. No project file was edited." };
        }
        finally { _writes.Release(); }
    }

    public async Task<ProjectItemResult> AddFileAsync(string projectName, string relativePath, string? initialContent, CancellationToken token)
    {
        using var plan = await PrepareAddFileAsync(projectName, relativePath, initialContent, token);
        return await plan.CommitAsync(token);
    }
    public async Task<ProjectItemResult> RenameFileAsync(string path, string newFileName, CancellationToken token)
    {
        using var plan = await PrepareRenameFileAsync(path, newFileName, token);
        return await plan.CommitAsync(token);
    }
    public Task<ProjectItemResult> RemoveFileAsync(string path, CancellationToken token) => throw new NotSupportedException("Project item removal is not supported by POMP for VS Code.");
    public Task<IPreparedProjectItemChange> PrepareRemoveFileAsync(string path, bool deleteFromDisk, CancellationToken token) => throw new NotSupportedException("Project item removal is disabled.");

    public async Task<IPreparedPackageChange> PreparePackageChangeAsync(string projectName, string action, string packageId, string? version, CancellationToken token)
    {
        if (action is not ("install" or "update" or "uninstall") || !Regex.IsMatch(packageId, @"\A[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\z") ||
            version != null && (action == "uninstall" || !Regex.IsMatch(version, @"\A[0-9][A-Za-z0-9.+-]{0,127}\z"))) throw new ArgumentException("Invalid NuGet operation, package ID or version.");
        var project = workspace.Select(projectName);
        var fingerprint = await FingerprintAsync(project, token);
        var current = DotNetWorkspace.ReadProject(project).Descendants().FirstOrDefault(e => e.Name.LocalName == "PackageReference" && string.Equals((string?)e.Attribute("Include"), packageId, StringComparison.OrdinalIgnoreCase));
        if (current == null && action is "update" or "uninstall") throw new InvalidOperationException("No matching direct package reference in the selected project.");
        var installed = current == null ? null : (string?)current.Attribute("Version") ?? current.Elements().FirstOrDefault(e => e.Name.LocalName == "Version")?.Value ?? "centrally managed";
        return new PackagePlan(this, project, fingerprint, action, packageId, version, installed);
    }

    private sealed class PackagePlan(VsCodeSolutionAdapter owner, string project, string fingerprint, string action, string id, string? version, string? currentVersion) : IPreparedPackageChange
    {
        private int _used;
        public string ProjectName => Path.GetFileNameWithoutExtension(project);
        public string ProjectPath => project;
        public string Action => action;
        public string PackageId => id;
        public string? CurrentVersion => currentVersion;
        public string? Version => version;
        public void Dispose() => Interlocked.Exchange(ref _used, 1);
        public Task<PackageOperationResult> CommitAsync(CancellationToken token)
        {
            if (Interlocked.Exchange(ref _used, 1) != 0) throw new InvalidOperationException("This package approval was already consumed.");
            return owner.ApplyPackageAsync(this, fingerprint, token);
        }
    }

    private async Task<PackageOperationResult> ApplyPackageAsync(PackagePlan plan, string fingerprint, CancellationToken token)
    {
        await _writes.WaitAsync(token);
        try
        {
            var project = workspace.Verify(plan.ProjectPath);
            await RequireClosedAsync(project, token);
            if (fingerprint != await FingerprintAsync(project, token)) throw new InvalidOperationException("The project changed after approval.");
            var remove = plan.Action == "uninstall";
            var args = new List<string> { remove ? "remove" : "add", project, "package", plan.PackageId };
            if (plan.Version != null) args.AddRange(["--version", plan.Version]);
            var result = await workspace.Cli.RunAsync("dotnet", args, token, timeoutSeconds: 600);
            var version = result.ExitCode == 0 && !remove ? (await ListPackagesAsync(project, token)).FirstOrDefault(p => StringComparer.OrdinalIgnoreCase.Equals(p.Id, plan.PackageId))?.Version : null;
            return new() { Succeeded = result.ExitCode == 0, Project = plan.ProjectName, PackageId = plan.PackageId, Version = version, Error = result.ExitCode == 0 ? null : result.Combined };
        }
        finally { _writes.Release(); }
    }
    public async Task<PackageOperationResult> InstallPackageAsync(string projectName, string packageId, string? version, CancellationToken token)
    {
        using var plan = await PreparePackageChangeAsync(projectName, "install", packageId, version, token);
        return await plan.CommitAsync(token);
    }
    public async Task<PackageOperationResult> UninstallPackageAsync(string projectName, string packageId, CancellationToken token)
    {
        using var plan = await PreparePackageChangeAsync(projectName, "uninstall", packageId, null, token);
        return await plan.CommitAsync(token);
    }
}
