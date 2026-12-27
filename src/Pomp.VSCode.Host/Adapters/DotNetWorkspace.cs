using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

internal sealed class DotNetWorkspace(WorkspaceRpc rpc)
{
    public WorkspaceProcess Cli { get; } = new(rpc);
    public const string Unsupported = "No supported .NET project was found in this workspace. Select a local folder containing a .csproj or .sln and install the .NET SDK.";
    public bool Available
    {
        get
        {
            if (Cli.Find("dotnet") == null) return false;
            foreach (var path in Discover().Where(IsProject))
            {
                try { Verify(path); return true; }
                catch (Exception ex) when (ex is XmlException or IOException or UnauthorizedAccessException or InvalidDataException or ArgumentException) { continue; }
            }
            return false;
        }
    }

    private IEnumerable<string> Discover()
    {
        var todo = new Stack<string>();
        todo.Push(rpc.Root);
        var remaining = 50000;
        while (todo.TryPop(out var directory))
        {
            rpc.Lifetime.ThrowIfCancellationRequested();
            foreach (var entry in new DirectoryInfo(directory).EnumerateFileSystemInfos("*", new EnumerationOptions { IgnoreInaccessible = true, AttributesToSkip = FileAttributes.ReparsePoint | FileAttributes.System }))
            {
                if (--remaining < 0) yield break;
                if (entry is DirectoryInfo)
                {
                    if (entry.Name is not ("bin" or "obj" or ".git" or ".pomp" or ".vs" or "node_modules" or "packages" or "dist" or "out")) todo.Push(entry.FullName);
                }
                else if (entry.Extension.ToLowerInvariant() is ".csproj" or ".sln" or ".slnx") yield return entry.FullName;
            }
        }
    }

    public IReadOnlyList<string> Paths() => Discover().Order(StringComparer.OrdinalIgnoreCase).ToArray();
    public static bool IsProject(string path) => path.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase);
    public string Verify(string path)
    {
        path = rpc.Resolve(path);
        if (!File.Exists(path) || Path.GetExtension(path).ToLowerInvariant() is not (".csproj" or ".sln" or ".slnx")) throw new NotSupportedException(Unsupported);
        if (IsProject(path)) ReadProject(path);
        else VerifySolution(path);
        return path;
    }

    private void VerifySolution(string path)
    {
        var directory = Path.GetDirectoryName(path)!;
        if (new FileInfo(path).Length > 8 * 1024 * 1024) throw new InvalidDataException("Solution file exceeds 8 MiB.");
        IEnumerable<string> projects;
        if (path.EndsWith(".slnx", StringComparison.OrdinalIgnoreCase))
        {
            using var xml = XmlReader.Create(path, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null });
            var solution = XElement.Load(xml);
            if (solution.Name.LocalName != "Solution") throw new InvalidDataException("Invalid .NET solution.");
            projects = solution.Descendants().Where(e => e.Name.LocalName == "Project").Select(e => (string?)e.Attribute("Path") ?? "");
        }
        else
        {
            projects = File.ReadLines(path).Where(line => line.TrimStart().StartsWith("Project(", StringComparison.OrdinalIgnoreCase))
                .Where(line => !line.Contains("66A26720-8FB5-11D2-AA7E-00C04F688DDE", StringComparison.OrdinalIgnoreCase) &&
                               !line.Contains("2150E333-8FDC-42A3-9474-1A3956D46DE8", StringComparison.OrdinalIgnoreCase))
                .Select(line => Regex.Match(line, """=\s*"[^"]*"\s*,\s*"([^"]+)"\s*,""", RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100)).Groups[1].Value);
        }
        var found = false;
        foreach (var project in projects)
        {
            if (!IsProject(project)) throw new NotSupportedException("Choose a C# project; this solution contains an unsupported project.");
            Verify(Path.Combine(directory, project));
            found = true;
        }
        if (!found) throw new NotSupportedException(Unsupported);
    }

    public static XElement ReadProject(string path)
    {
        using var xml = XmlReader.Create(path, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 4194304 });
        var root = XElement.Load(xml);
        if (root.Name.LocalName != "Project") throw new InvalidDataException("Invalid .NET project: " + path);
        return root;
    }

    public string Select(string name, bool projectOnly = true)
    {
        var matches = Discover().Where(p => (!projectOnly || IsProject(p)) && new[] { Path.GetFileNameWithoutExtension(p), Path.GetFileName(p), p, Path.GetRelativePath(rpc.Root, p) }
            .Contains(name.Replace('/', Path.DirectorySeparatorChar), StringComparer.OrdinalIgnoreCase)).Take(2).ToArray();
        if (matches.Length != 1) throw new ArgumentException($"Select one existing, unambiguous .NET project: {name}.");
        return Verify(matches[0]);
    }

    public string[] Targets(string? name, bool tests)
    {
        if (!string.IsNullOrWhiteSpace(name)) return [Select(name, projectOnly: !tests)];
        var paths = Paths();
        var solutions = paths.Where(p => !IsProject(p)).ToArray();
        if (tests && solutions.Length == 1) return [Verify(solutions[0])];
        var projects = paths.Where(IsProject).Select(Verify).ToArray();
        if (projects.Length == 0) throw new NotSupportedException(Unsupported);
        return projects;
    }
}
