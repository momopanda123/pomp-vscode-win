using Pomp.Diagnostics;
using Pomp.Hosting;
using Pomp.Permissions;
using Pomp.Tools;

namespace Pomp.VSCode.Host.Adapters;

internal sealed class VsCodeSupportedTools
{
    private readonly HashSet<string> _names = new(StringComparer.Ordinal);
    public IReadOnlyCollection<string> Names => _names;
    /// <summary>Includes the control tools, which Core's session runs itself: they are neither in the catalog nor in <see cref="Names"/>.</summary>
    public bool Allows(string name) => _names.Contains(name) ||
        name is "delegate_task" or "task_status" or "task_cancel" or "run_team" or "computer" or "team_message";

    public VsCodeSupportedTools(IReadOnlySet<string> capabilities, bool dotnet, bool git, bool isolation)
    {
        _names.UnionWith([VsCodeStateTool.Name, VsCodeCommandTool.Name, VsCodeActionTool.Name, "pomp_settings", "run_terminal", "terminal_status", "interactive_terminal", "present_case_feedback",
            "propose_knowledge", "manage_knowledge", "manage_skills", "manage_mcp", "request_goal_run", "chat_sessions"]);
        bool Supports(string name) => capabilities.Contains(name);
        if (Supports("editor")) _names.Add(HostToolNames.QuerySolution);
        if (Supports("buffers")) _names.UnionWith([HostToolNames.ReadBuffer, HostToolNames.EditBufferHashline]);
        if (Supports("buffers") && isolation) _names.Add("run_sandboxed_command");
        if (Supports("editor") && Supports("buffers")) _names.UnionWith([HostToolNames.GetEditorContext, "search_codebase", "build_codebase_context", "remember_code_summary"]);
        if (Supports("diagnostics")) _names.Add(HostToolNames.ReadErrorList);
        if (Supports("diagnostics") && Supports("buffers") && Supports("editor")) _names.UnionWith(["review_source", "report_review_findings"]);
        if (Supports("output")) _names.Add(HostToolNames.ReadOutputWindow);
        if (Supports("build")) _names.Add(HostToolNames.BuildSolution);
        if (dotnet && Supports("dotnet")) _names.UnionWith([HostToolNames.GetMsBuildProperties, HostToolNames.ManageNuget, HostToolNames.AddProjectFile, HostToolNames.RenameProjectFile]);
        if (Supports("tests")) _names.Add(HostToolNames.ManageTests);
        if (git && Supports("git")) _names.Add(HostToolNames.ManageGit);
        if (Supports("debugger")) _names.UnionWith([HostToolNames.ControlDebugger, HostToolNames.GetDebugState, HostToolNames.ListBreakpoints, HostToolNames.ManageBreakpoints]);
        if (Supports("bookmarks")) _names.Add(HostToolNames.ListBookmarks);
        if (Supports("bookmarks") && Supports("buffers")) _names.Add(HostToolNames.AddBookmark);
    }

    public ICustomToolRegistry CreateRegistry(VsCodeAdapterFactory adapters, IPompHostEnvironment environment, IPompLogger logger)
    {
        var registry = new CustomToolRegistry();
        foreach (var tool in HostToolCatalog.CreateAll(adapters, environment, new BufferSnapshotStore(), logger))
        {
            if (!Allows(tool.Definition.Name)) continue;
            DescribeAdapter(tool.Definition);
            registry.Register(tool.Definition.Name switch
            {
                HostToolNames.QuerySolution or HostToolNames.BuildSolution or HostToolNames.ManageTests => adapters.Tasks.Wrap(tool),
                HostToolNames.EditBufferHashline => new ApprovedBufferTool((IPreparedHostTool)tool, adapters.Buffers),
                HostToolNames.GetMsBuildProperties or HostToolNames.ManageNuget or HostToolNames.AddProjectFile or HostToolNames.RenameProjectFile => new EvaluationTool(tool),
                _ => tool,
            });
        }
        registry.Register(new VsCodeStateTool(adapters.Rpc));
        registry.Register(new VsCodeCommandTool(adapters.Rpc));
        registry.Register(new VsCodeActionTool(adapters.Rpc));
        return registry;
    }

    // Only the tools in this registry have these adapter semantics. Keep the common schemas and limits.
    private static void DescribeAdapter(HostToolDefinition definition)
    {
        switch (definition.Name)
        {
            case HostToolNames.AddProjectFile:
            case HostToolNames.RenameProjectFile:
                definition.Description = "After approval, " + (definition.Name == HostToolNames.AddProjectFile ? "create a new UTF-8 file" : "rename an existing closed file") +
                    " in an SDK-style C# project. Runs dotnet msbuild to verify implicit inclusion. Does not edit project files; a filesystem change may remain if inclusion fails.";
                break;
            case HostToolNames.GetMsBuildProperties:
                definition.Description = "Read evaluated properties of a .NET project using dotnet msbuild -getProperty. Requires approval; project evaluation can run code.";
                break;
            case HostToolNames.ManageNuget:
                definition.Description += " Even listing packages requires approval: the .NET CLI can run MSBuild code.";
                break;
            case HostToolNames.ReadBuffer:
                definition.Description += " Use these anchors with edit_buffer_hashline for both saved and unsaved files.";
                break;
            case HostToolNames.EditBufferHashline:
                definition.Description += " Use this for saved files too. VS Code direct disk edits are disabled by default.";
                break;
            case HostToolNames.ReadErrorList:
                definition.Description += " These are VS Code Problems entries. A build does not necessarily refresh them.";
                break;
            case HostToolNames.ReadOutputWindow:
                definition.Description += " Only build and test output captured by POMP is available, not other VS Code output channels.";
                definition.Parameters["properties"]!["pane"]!["description"] = "Build (default) or POMP. Both refer to the same captured output.";
                break;
            case HostToolNames.AddBookmark:
                definition.Description += " Bookmarks belong to this conversation.";
                break;
            case HostToolNames.ListBookmarks:
                definition.Description += " Includes this conversation's bookmarks in open and closed files.";
                break;
        }
    }

    private abstract class Decorator(IHostTool tool) : IPreparedHostTool
    {
        public HostToolDefinition Definition => tool.Definition;
        public virtual PermissionKind ResolvePermission(HostToolInvocation invocation) => tool.ResolvePermission(invocation);
        public Task<PermissionRequest?> DescribePermissionAsync(HostToolInvocation invocation, CancellationToken token) => tool.DescribePermissionAsync(invocation, token);
        public Task<HostToolResult> ExecuteAsync(HostToolInvocation invocation, CancellationToken token) => tool.ExecuteAsync(invocation, token);
        public abstract Task<IPreparedHostToolCall> PrepareAsync(HostToolInvocation invocation, CancellationToken token);
    }

    private sealed class ApprovedBufferTool(IPreparedHostTool tool, VsCodeTextBufferAdapter buffers) : Decorator(tool)
    {
        public override async Task<IPreparedHostToolCall> PrepareAsync(HostToolInvocation invocation, CancellationToken token)
        {
            var pins = new VsCodeTextBufferAdapter.Approval();
            var prepared = await buffers.WithApprovalAsync(pins, () => tool.PrepareAsync(invocation, token));
            pins.Frozen = true;
            return new PinnedCall(prepared, pins, buffers);
        }
        private sealed class PinnedCall(IPreparedHostToolCall prepared, VsCodeTextBufferAdapter.Approval pins, VsCodeTextBufferAdapter buffers) : IPreparedHostToolCall
        {
            public PermissionRequest Permission => prepared.Permission;
            public Task<HostToolResult> ExecuteAsync(CancellationToken token) => buffers.WithApprovalAsync(pins, () => prepared.ExecuteAsync(token));
            public void Dispose() => prepared.Dispose();
        }
    }

    // Unlike a VS project-system query, dotnet list/msbuild can evaluate arbitrary project code.
    private sealed class EvaluationTool : Decorator
    {
        private readonly IHostTool _tool;
        public EvaluationTool(IHostTool tool) : base(tool) => _tool = tool;
        public override PermissionKind ResolvePermission(HostToolInvocation invocation)
        {
            var permission = _tool.ResolvePermission(invocation);
            return permission is PermissionKind.None or PermissionKind.ProjectChange ? PermissionKind.ProcessExec : permission;
        }
        public override async Task<IPreparedHostToolCall> PrepareAsync(HostToolInvocation invocation, CancellationToken token)
        {
            var permission = _tool.ResolvePermission(invocation);
            if (permission == PermissionKind.None) return new Evaluation(_tool, invocation);
            var plan = await ((IPreparedHostTool)_tool).PrepareAsync(invocation, token);
            if (permission == PermissionKind.ProjectChange)
            {
                plan.Permission.Message += "\nRuns dotnet msbuild to check project inclusion. Project evaluation may execute code. The project file itself will not be edited.";
                plan.Permission.RequiresUserDecision = true;
                plan.Permission.CanRemember = false;
            }
            return plan;
        }
        private sealed class Evaluation(IHostTool tool, HostToolInvocation invocation) : IPreparedHostToolCall
        {
            private int _used;
            public PermissionRequest Permission { get; } = new()
            {
                Title = "Allow .NET project evaluation?", Message = "Running the .NET CLI may execute MSBuild code in this workspace.",
                Target = (string?)invocation.Arguments["project"] ?? "All projects", CanRemember = false, RequiresUserDecision = true,
            };
            public Task<HostToolResult> ExecuteAsync(CancellationToken token) => Interlocked.Exchange(ref _used, 1) == 0
                ? tool.ExecuteAsync(invocation, token) : throw new InvalidOperationException("Approval already consumed.");
            public void Dispose() => Interlocked.Exchange(ref _used, 1);
        }
    }
}
