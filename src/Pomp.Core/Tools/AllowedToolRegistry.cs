using System;
using System.Collections.Generic;
using System.Linq;
using Pomp.Hosting;

namespace Pomp.Tools
{
    /// <summary>One view for session registration, the engine handshake, ACP, and direct lookups.</summary>
    internal sealed class AllowedToolRegistry : ICustomToolRegistry, IPompToolAllowlist
    {
        private readonly ICustomToolRegistry _inner;
        private readonly IPompToolAllowlist _policy;
        private readonly HashSet<string> _excluded = new HashSet<string>(StringComparer.Ordinal);

        internal AllowedToolRegistry(ICustomToolRegistry inner, IPompToolAllowlist policy)
        {
            _inner = inner;
            _policy = policy;
        }

        public bool IsToolAllowed(string toolName) => _policy.IsToolAllowed(toolName);

        public void Register(IHostTool tool)
        {
            var name = tool.Definition.Name;
            if (IsToolAllowed(name)) _inner.Register(tool);
            else _excluded.Add(name);
        }

        public IReadOnlyList<HostToolDefinition> GetDefinitions() =>
            _inner.GetDefinitions().Where(tool => IsToolAllowed(tool.Name)).ToArray();

        public bool TryGet(string toolName, out IHostTool tool)
        {
            if (IsToolAllowed(toolName)) return _inner.TryGet(toolName, out tool);
            tool = null!;
            return false;
        }

        // A stale engine snapshot must not reclassify an excluded host tool as a native command.
        // The host allowlist does not govern native tools or unrelated MCP servers.
        // The session's own control tools are not registry tools, so the allowlist does not list them.
        internal bool ExcludedFromSnapshot(string name, string? source) =>
            !HostControlTools.IsNative(name, desktop: true) && name != HostControlTools.TeamMessage && !IsToolAllowed(name)
            && (source == "host" || _excluded.Contains(name) || HostToolNames.All.Contains(name) || _inner.TryGet(name, out _));
    }
}
