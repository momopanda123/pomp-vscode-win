using System;
using System.Threading;
using System.Threading.Tasks;

namespace Pomp.Hosting
{
    public interface IPompProfileEnvironment
    {
        string ProfileDirectory { get; }
        string? UserTeamsDirectory { get; }
    }

    /// <summary>Editor-specific names and navigation for POMP's help and remote window label.</summary>
    public interface IPompHostHelp
    {
        string ApplicationName { get; }
        string SettingsLocation { get; }
        string ShortcutsLocation { get; }
        string EditorShortcutGroup { get; }
        string MouseHelp { get; }
        string PermissionHelp { get; }
        string ShortcutNote { get; }
    }

    public interface IPompToolAllowlist
    {
        bool IsToolAllowed(string toolName);
    }

    /// <summary>Workspace-bound editor events shared by every conversation and private worker.</summary>
    public interface IPompEditorStateSource
    {
        long RootGeneration { get; }
        event Func<CancellationToken, Task>? EditorStateChanged;
    }

    public interface IPompHostRuntimeInfo
    {
        /// <summary>Engine integration identifier, not a capability check.</summary>
        string HostKind { get; }
        string DiskEditPolicy { get; } // "deny" | "guarded"
    }
}
