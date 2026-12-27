using System;
using System.IO;
using System.Linq;
using Pomp.Bridge;
using Pomp.Features;

namespace Pomp.Hosting
{
    /// <summary>Applied to the child only, including short-lived account and model-sharing processes.</summary>
    internal static class EngineEnvironment
    {
        internal static bool GuardedDiskEdits(IPompHostEnvironment environment) =>
            environment is IPompHostRuntimeInfo { DiskEditPolicy: "guarded" };

        /// <summary>The path from one folder to another, or the full path on another drive.</summary>
        private static string RelativeName(string from, string to)
        {
            static string[] Parts(string path) => Path.GetFullPath(path).Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries);
            var start = Parts(from);
            var end = Parts(to);
            var shared = start.Zip(end, (a, b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase)).TakeWhile(same => same).Count();
            return shared == 0 ? Path.GetFullPath(to)
                : string.Join("\\", Enumerable.Repeat("..", start.Length - shared).Concat(end.Skip(shared)));
        }

        internal static void Apply(OmpLaunchOptions launch, IPompHostEnvironment environment, PompSessionOptions? options = null, string? profile = null)
        {
            var variables = launch.Environment;
            var isolated = environment as IPompProfileEnvironment;
            variables["POMP_HOST_KIND"] = (environment as IPompHostRuntimeInfo)?.HostKind ?? string.Empty;
            variables["POMP_DISK_EDIT_POLICY"] = GuardedDiskEdits(environment) ? "guarded" : "deny";
            variables["POMP_LOCAL_SUBDIR"] = ProjectData.LocalSubdirectory;
            variables["POMP_DATA_DIR"] = Path.GetFullPath(environment.DataDirectory);
            variables["POMP_HOST_TOOLS"] = string.Empty; // Only the main engine has a host tool handshake.

            var home = ToolResourceFiles.Home(isolated?.ProfileDirectory ?? options?.UserHome);
            variables["POMP_USER_HOME"] = home;
            if (isolated == null)
            {
                variables["POMP_USER_TEAMS_DIR"] = options?.UserTeamsDirectory ?? string.Empty;
                return;
            }
            variables["POMP_USER_TEAMS_DIR"] = ToolResourceFiles.TeamsDirectory(home, isolated.UserTeamsDirectory);
            // omp joins PI_CONFIG_DIR to the user's home directory, which also commands and MCP servers need for
            // Git, NuGet, npm and other settings: the profile is named from there. Only a profile on another drive
            // has no relative name and becomes the home directory itself.
            var config = NativeMcpConfig.ConfigRoot(home);
            var user = Environment.GetEnvironmentVariable("USERPROFILE");
            var relative = string.IsNullOrEmpty(user) ? config : RelativeName(user!, config);
            if (Path.IsPathRooted(relative))
            {
                variables["HOME"] = variables["USERPROFILE"] = home;
                relative = NativeMcpConfig.DefaultConfigDirectory;
            }
            variables["PI_CONFIG_DIR"] = relative;
            // PI_PROFILE is a validated name, not a path, and OMP_PROFILE takes precedence over it.
            variables["PI_PROFILE"] = variables["OMP_PROFILE"] = profile ?? "default";
            variables["PI_CODING_AGENT_DIR"] = variables["OMP_AGENT_DIR"] = NativeMcpConfig.AgentDirectory(home, profile);
        }
    }
}
