using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Permissions;
using Pomp.Tools;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

/// <summary>What only VS Code itself can tell. Never changes anything, so it runs without an approval.</summary>
internal sealed class VsCodeStateTool(WorkspaceRpc rpc) : IHostTool
{
    public const string Name = "vscode_state";

    public HostToolDefinition Definition { get; } = new()
    {
        Name = Name, Label = "VS Code state", LoadMode = "essential",
        Description = "Read the state of VS Code itself (read-only). view: commands (command ids for run_vscode_command), run (outcome of an earlier runId; " +
            "waitSeconds waits for it), tabs (every open tab, including web pages and terminals), extensions, setting (one key; secrets are withheld), " +
            "tasks (all tasks of the workspace, also background ones), debug_configurations. filter narrows a list. When nextOffset is returned the list goes on: repeat with that offset.",
        Parameters = JObject.Parse("""
            {"type":"object","required":["view"],"additionalProperties":false,"properties":{
             "view":{"type":"string","enum":["commands","run","tabs","extensions","setting","tasks","debug_configurations"]},
             "filter":{"type":"string","maxLength":200,"description":"Lists: text the row contains."},
             "offset":{"type":"integer","minimum":0,"description":"Lists: nextOffset of the previous page."},
             "key":{"type":"string","maxLength":300,"description":"setting: exact key, e.g. editor.tabSize."},
             "runId":{"type":"string","maxLength":40,"description":"run: id returned by run_vscode_command or vscode_action."},
             "waitSeconds":{"type":"integer","minimum":0,"maximum":25}}}
            """),
    };

    public PermissionKind ResolvePermission(HostToolInvocation invocation) => PermissionKind.None;
    public Task<PermissionRequest?> DescribePermissionAsync(HostToolInvocation invocation, CancellationToken token) => Task.FromResult<PermissionRequest?>(null);
    public async Task<HostToolResult> ExecuteAsync(HostToolInvocation invocation, CancellationToken token) =>
        VsCodeRun.Result(await rpc.CallAsync<JObject>("ide.state", invocation.Arguments, token, VsCodeRun.Timeout));
}

/// <summary>Runs one VS Code command. A command can do anything the user can, so every run is asked for and never remembered.</summary>
internal sealed class VsCodeCommandTool(WorkspaceRpc rpc) : IPreparedHostTool
{
    public const string Name = "run_vscode_command";

    public HostToolDefinition Definition { get; } = new()
    {
        Name = Name, Label = "VS Code command", LoadMode = "essential",
        Description = "Run one VS Code command by id with JSON arguments, after user approval. Find ids with vscode_state view=commands. " +
            "Examples: simpleBrowser.show [\"http://localhost:3000/\"] opens a page inside VS Code; vscode.open [{\"$uri\":\"file:///C:/x/a.md\"}] opens a file. " +
            "Write {\"$uri\":\"...\"} where a command needs a URI. " + VsCodeRun.Outcome + " A command that opens a view returns no result: confirm it with vscode_state view=tabs. " +
            "Prefer the dedicated tools for builds, tests, edits, terminals, settings, tasks and debugging.",
        Parameters = JObject.Parse("""
            {"type":"object","required":["command"],"additionalProperties":false,"properties":{
             "command":{"type":"string","minLength":1,"maxLength":300,"description":"Command id."},
             "args":{"type":"array","items":{},"description":"Positional arguments of the command."}}}
            """),
    };

    public PermissionKind ResolvePermission(HostToolInvocation invocation) => PermissionKind.ProcessExec;
    public Task<PermissionRequest?> DescribePermissionAsync(HostToolInvocation invocation, CancellationToken token) => Task.FromResult<PermissionRequest?>(null);
    public Task<HostToolResult> ExecuteAsync(HostToolInvocation invocation, CancellationToken token) => Task.FromResult(HostToolResult.Error("A one-use approval is required."));

    public Task<IPreparedHostToolCall> PrepareAsync(HostToolInvocation invocation, CancellationToken token)
    {
        var command = (string?)invocation.Arguments["command"] is { Length: > 0 } id ? id : throw new ArgumentException("command is required.");
        var args = invocation.Arguments["args"] switch
        {
            null or { Type: JTokenType.Null } => new JArray(),
            JArray list => (JArray)list.DeepClone(),
            _ => throw new ArgumentException("args must be an array."),
        };
        return Task.FromResult<IPreparedHostToolCall>(new VsCodeRun(rpc, Name, new JObject { ["command"] = command }, "commands.run", new JObject { ["command"] = command, ["args"] = args },
            command, PompLanguage.Pick("이 VS Code 명령을 실행할까요?", "Run this VS Code command?"), command + "\n" + args.ToString(Formatting.Indented)));
    }
}

/// <summary>Changes to VS Code whose effect can be shown before and read back after: settings, tasks and debug launches.</summary>
internal sealed class VsCodeActionTool(WorkspaceRpc rpc) : IPreparedHostTool
{
    public const string Name = "vscode_action";
    private sealed record Plan(string Target, string Detail, string Signature);

    public HostToolDefinition Definition { get; } = new()
    {
        Name = Name, Label = "VS Code action", LoadMode = "essential",
        Description = "Change VS Code after user approval. set_setting: key, value (omit it to remove the setting) and target workspace (default) or user; POMP's own and security settings are refused. " +
            "run_task: name from vscode_state view=tasks, also a background task such as a dev server; stop_task: runId of such a task. " +
            "start_debugging: name from vscode_state view=debug_configurations; then use get_debug_state. " + VsCodeRun.Outcome +
            " A task's output is in its VS Code terminal; its result holds the exit code. Use build_solution and manage_tests for builds and tests.",
        Parameters = JObject.Parse("""
            {"type":"object","required":["action"],"additionalProperties":false,"properties":{
             "action":{"type":"string","enum":["set_setting","run_task","stop_task","start_debugging"]},
             "key":{"type":"string","maxLength":300},"value":{"description":"set_setting: any JSON value."},
             "target":{"type":"string","enum":["workspace","user"]},
             "name":{"type":"string","maxLength":300},"runId":{"type":"string","maxLength":40}}}
            """),
    };

    public PermissionKind ResolvePermission(HostToolInvocation invocation) => PermissionKind.ProcessExec;
    public Task<PermissionRequest?> DescribePermissionAsync(HostToolInvocation invocation, CancellationToken token) => Task.FromResult<PermissionRequest?>(null);
    public Task<HostToolResult> ExecuteAsync(HostToolInvocation invocation, CancellationToken token) => Task.FromResult(HostToolResult.Error("A one-use approval is required."));

    public async Task<IPreparedHostToolCall> PrepareAsync(HostToolInvocation invocation, CancellationToken token)
    {
        var change = (JObject)invocation.Arguments.DeepClone();
        var plan = await rpc.CallAsync<Plan>("ide.plan", change, token);
        change["signature"] = plan.Signature;
        var title = (string?)change["action"] switch
        {
            "set_setting" => PompLanguage.Pick("이 VS Code 설정을 바꿀까요?", "Change this VS Code setting?"),
            "run_task" => PompLanguage.Pick("이 VS Code 작업을 실행할까요?", "Run this VS Code task?"),
            "stop_task" => PompLanguage.Pick("이 VS Code 작업을 중지할까요?", "Stop this VS Code task?"),
            _ => PompLanguage.Pick("이 구성으로 디버깅을 시작할까요?", "Start debugging with this configuration?"),
        };
        return new VsCodeRun(rpc, Name, new JObject { ["action"] = change["action"] }, "ide.apply", change, plan.Target, title, plan.Target + "\n" + plan.Detail);
    }
}

/// <summary>One approved call, frozen when it was shown.</summary>
internal sealed class VsCodeRun(WorkspaceRpc rpc, string tool, JObject policy, string method, JObject parameters, string target, string title, string message) : IPreparedHostToolCall
{
    internal const string Outcome = "status `running` means it has not ended (it may be waiting for the user): it is not a success. Read its outcome with vscode_state view=run and the runId.";
    /// <summary>Longer than the extension waits for an outcome (25 s).</summary>
    internal static readonly TimeSpan Timeout = TimeSpan.FromSeconds(40);
    private int _used;

    public PermissionRequest Permission { get; } = new()
    {
        Source = PermissionSource.HostTool, Kind = PermissionKind.ProcessExec, ToolName = tool, Target = target, Title = title, Message = message,
        CanRemember = false, RequiresUserDecision = true,
    };

    public async Task<HostToolResult> ExecuteAsync(CancellationToken token)
    {
        if (Interlocked.Exchange(ref _used, 1) != 0) return HostToolResult.Error("This approval was already used.");
        HostExecutionPolicy.Require(rpc.Guard.Root, tool, policy);
        return Result(await rpc.CallAsync<JObject>(method, parameters, token, Timeout));
    }

    internal static HostToolResult Result(JObject outcome)
    {
        var text = outcome.ToString(Formatting.None);
        return (string?)outcome["status"] == "failed" ? HostToolResult.Error(text) : HostToolResult.Text(text);
    }

    public void Dispose() => Interlocked.Exchange(ref _used, 1);
}
