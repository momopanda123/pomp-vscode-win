using System;
using System.IO;
using System.Linq;
using System.Reflection;
using Pomp.Internal;

namespace Pomp.Features
{
    /// <summary>
    /// Where a workspace keeps what POMP knows about it: everything lives in <c>&lt;root&gt;/.pomp/</c>, so deleting that one folder resets
    /// POMP for the project. The shared project files (rules, skills, hooks, teams, agents, knowledge, permissions.json) sit directly in
    /// it; host data (conversations, command logs, ...) under <c>.pomp/local/</c>, which the parent <c>.gitignore</c>
    /// keeps out of commits. Workspace trust and remembered tool approvals stay outside the project: a repository must not be able to ship them.
    /// </summary>
    internal static class ProjectData
    {
        internal static void CheckDirectPath(string file)
        {
            for (var current = file; !string.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
            {
                try
                {
                    // File.Exists follows links and returns false for dangling ones; inspect the entry itself instead.
                    if ((System.IO.File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                        throw new IOException("The path traverses a symbolic link or junction.");
                }
                catch (FileNotFoundException) { }
                catch (DirectoryNotFoundException) { }
            }
        }

        internal const string FolderName = ".pomp";
        internal const string LocalName = "local";
        // Never fall back to a sibling host's store if the product is packaged without its layout.
        internal static readonly string LocalSubdirectory = typeof(ProjectData).Assembly
            .GetCustomAttributes<AssemblyMetadataAttribute>().Single(a => a.Key == "Pomp.LocalSubdirectory").Value!;

        /// <summary><c>&lt;root&gt;/.pomp</c>: the full root without a trailing separator.</summary>
        internal static string ProjectFolder(string workspaceRoot) => Path.Combine(Path.GetFullPath(workspaceRoot).TrimEnd('\\', '/'), FolderName);

        /// <summary>Shared between products only for the ignore rule and locks on shared project files.</summary>
        internal static string SharedLocalFolder(string workspaceRoot) => Path.Combine(ProjectFolder(workspaceRoot), LocalName);

        internal static string LocalFolder(string workspaceRoot) => Path.Combine(SharedLocalFolder(workspaceRoot), LocalSubdirectory);

        /// <summary>Whether a folder met while scanning a workspace is a <c>.pomp/local</c> (scans leave it out; the rest of <c>.pomp</c> is the project's).</summary>
        internal static bool IsLocalFolder(string directory) =>
            string.Equals(Path.GetFileName(directory), LocalName, StringComparison.OrdinalIgnoreCase) && string.Equals(Path.GetFileName(Path.GetDirectoryName(directory)), FolderName, StringComparison.OrdinalIgnoreCase);

        /// <summary>A host-local workspace file.</summary>
        internal static string File(string workspaceRoot, string name) => Path.Combine(Prepare(workspaceRoot), name);

        /// <summary>A host-local workspace folder.</summary>
        internal static string Folder(string workspaceRoot, string name) => Path.Combine(Prepare(workspaceRoot), name);

        /// <summary>The workspace's conversation folder (omp's <c>--session-dir</c>).</summary>
        internal static string Sessions(string workspaceRoot) => Folder(workspaceRoot, "sessions");

        /// <summary>
        /// Creates the product folder and ignores the entire local tree. A folder that cannot be created (a read-only
        /// share) is left to the store's own write to report.
        /// </summary>
        internal static string Prepare(string workspaceRoot)
        {
            var shared = SharedLocalFolder(workspaceRoot);
            var local = Path.Combine(shared, LocalSubdirectory);
            CheckDirectPath(local);
            try
            {
                Directory.CreateDirectory(local);
                var ignore = Path.Combine(shared, ".gitignore");
                if (!System.IO.File.Exists(ignore)) AtomicFile.WriteAllText(ignore, "*\n");
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return local;
        }
    }
}
