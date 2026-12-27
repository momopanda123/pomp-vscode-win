using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Pomp.Adapters;
using Pomp.Tools;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

internal sealed class VsCodeGitAdapter(WorkspaceRpc rpc) : IGitAdapter
{
    private readonly WorkspaceProcess _cli = new(rpc);
    private readonly SemaphoreSlim _writes = new(1, 1);
    private Task<CommandResult> GitAsync(CancellationToken token, string[] args, int limit = 1024 * 1024) =>
        _cli.RunAsync("git", ["--no-pager", "--literal-pathspecs", "-c", "color.ui=false", "-c", "credential.interactive=false", .. args], token, limit, workingDirectory: _repository?.Root);
    private PathGuard? _repository;

    /// <summary>The repository around the workspace folder, which may be one of its subfolders.</summary>
    private async Task<bool> IsRepositoryAsync(CancellationToken token)
    {
        var result = await _cli.RunAsync("git", ["rev-parse", "--show-toplevel"], token);
        var root = result.ExitCode == 0 ? Path.GetFullPath(result.Output.TrimEnd('\r', '\n')) : null;
        if (root == null) _repository = null;
        else if (!string.Equals(root, _repository?.Root, StringComparison.OrdinalIgnoreCase)) _repository = new(root);
        return _repository != null;
    }

    private async Task RequireRootAsync(CancellationToken token)
    {
        if (!await IsRepositoryAsync(token)) throw new InvalidOperationException("The workspace is not inside a Git repository.");
    }

    public async Task<GitStatus> GetStatusAsync(CancellationToken token)
    {
        if (!await IsRepositoryAsync(token)) return new();
        var status = new GitStatus { IsRepository = true, RepositoryRoot = _repository!.Root };
        var data = (await GitAsync(token, ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"], 8 * 1024 * 1024)).RequireSuccess();
        var fields = data.Split('\0');
        for (int i = 0; i < fields.Length; i++)
        {
            var row = fields[i];
            if (row.StartsWith("# branch.head ", StringComparison.Ordinal)) status.Branch = row[14..] is "(detached)" ? null : row[14..];
            else if (row.StartsWith("# branch.oid ", StringComparison.Ordinal)) status.HeadCommit = row[13..] is "(initial)" ? null : row[13..];
            else if (row.StartsWith("# branch.upstream ", StringComparison.Ordinal)) status.Upstream = row[18..];
            else if (row.StartsWith("# branch.ab ", StringComparison.Ordinal))
            {
                var ab = row[12..].Split(' ');
                status.Ahead = int.Parse(ab[0], CultureInfo.InvariantCulture);
                status.Behind = -int.Parse(ab[1], CultureInfo.InvariantCulture);
            }
            else if (row.StartsWith("? ", StringComparison.Ordinal)) status.Changes.Add(new() { Path = row[2..], IndexStatus = '?', WorkTreeStatus = '?' });
            else if (row.Length > 1 && row[0] is '1' or '2' or 'u')
            {
                var parts = row.Split(' ', row[0] == '1' ? 9 : row[0] == '2' ? 10 : 11);
                status.Changes.Add(new GitFileChange
                {
                    Path = parts[^1], OriginalPath = row[0] == '2' ? fields[++i] : null,
                    IndexStatus = row[2] == '.' ? ' ' : row[2], WorkTreeStatus = row[3] == '.' ? ' ' : row[3],
                });
            }
        }
        return status;
    }

    private string Relative(string path)
    {
        var relative = Path.GetRelativePath(_repository!.Root, rpc.Resolve(path)).Replace('\\', '/');
        if (relative == "." || relative.Equals(".git", StringComparison.OrdinalIgnoreCase) || relative.StartsWith(".git/", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Expected a repository file path.");
        return relative;
    }

    public async Task<GitDiffResult> GetDiffAsync(GitDiffRequest request, CancellationToken token)
    {
        await RequireRootAsync(token);
        var args = new List<string> { "diff", "--no-ext-diff", "--no-textconv", "--no-color" };
        if (request.Staged) args.Add("--cached");
        args.Add("--");
        if (request.Path != null) args.Add(Relative(request.Path));
        var result = await GitAsync(token, args.ToArray(), Math.Clamp(request.MaxChars, 0, 1024 * 1024));
        if (result.ExitCode != 0) throw new InvalidOperationException(result.Error);
        return new() { Diff = result.Output, Truncated = result.Truncated };
    }

    private async Task<GitCommandResult> WriteAsync(Func<Task<GitCommandResult>> action, CancellationToken token)
    {
        await _writes.WaitAsync(token);
        try
        {
            await RequireRootAsync(token);
            return await action();
        }
        catch (Exception ex) when (ex is InvalidOperationException or ArgumentException or IOException or UnauthorizedAccessException or NotSupportedException or TimeoutException)
        {
            return new() { ExitCode = -1, Error = ex.Message };
        }
        finally { _writes.Release(); }
    }

    private static GitCommandResult Result(CommandResult result) => new()
    {
        Succeeded = result.ExitCode == 0, ExitCode = result.ExitCode, Output = result.Combined,
        Error = result.ExitCode == 0 ? null : result.Combined,
    };

    public Task<GitCommandResult> CommitAsync(GitCommitRequest request, CancellationToken token) => WriteAsync(async () =>
    {
        if (string.IsNullOrWhiteSpace(request.Message) || request.Message.Contains('\0') || request.StageAll && request.Paths?.Count > 0)
            throw new ArgumentException("Expected a commit message and either explicit paths or stageAll.");
        var paths = request.Paths?.Select(Relative).ToArray() ?? [];
        var temp = Path.GetTempFileName();
        try
        {
            await File.WriteAllTextAsync(temp, request.Message, new UTF8Encoding(false), token);
            if (request.StageAll || paths.Length > 0)
            {
                var staged = await GitAsync(token, request.StageAll ? ["add", "-A", "--", "."] : ["add", "--", .. paths]);
                if (staged.ExitCode != 0) return Result(staged);
            }
            await RequireRootAsync(token);
            var result = Result(await GitAsync(token, ["commit", "--file", temp, "--"], 65536));
            if (result.Succeeded)
            {
                var revision = await GitAsync(token, ["rev-parse", "HEAD"]);
                if (revision.ExitCode == 0) result.CommitId = revision.Output.Trim();
            }
            return result;
        }
        finally { File.Delete(temp); }
    }, token);

    public Task<GitCommandResult> PushAsync(GitPushRequest request, CancellationToken token) => WriteAsync(async () =>
    {
        var status = await GetStatusAsync(token);
        var branch = request.Branch ?? status.Branch ?? throw new InvalidOperationException("Cannot push a detached HEAD.");
        if (string.IsNullOrWhiteSpace(branch) || branch.StartsWith('-') || branch.StartsWith('+') || branch.Contains(':') || branch == "HEAD" ||
            (await GitAsync(token, ["check-ref-format", "refs/heads/" + branch])).ExitCode != 0)
            throw new ArgumentException("Invalid branch name.");
        var remote = request.Remote;
        if (remote == null)
        {
            var configured = await GitAsync(token, ["config", "--get", $"branch.{branch}.remote"]);
            remote = configured.ExitCode == 1 ? "origin" : configured.RequireSuccess().Trim();
        }
        if (!Regex.IsMatch(remote, @"\A[a-zA-Z0-9_][a-zA-Z0-9._-]*\z") ||
            !(await GitAsync(token, ["remote"])).RequireSuccess().Split(['\r', '\n']).Contains(remote, StringComparer.Ordinal))
            throw new ArgumentException("Expected a configured Git remote name, not a URL or push option.");
        var mirror = await GitAsync(token, ["config", "--bool", "--get", $"remote.{remote}.mirror"]);
        if (mirror.ExitCode != 1 && mirror.RequireSuccess().Trim() != "false") throw new InvalidOperationException("Mirror pushes are disabled.");
        await RequireRootAsync(token);
        var args = new List<string> { "-c", $"remote.{remote}.mirror=false", "push", "--no-force", "--no-follow-tags", "--recurse-submodules=no" };
        if (request.SetUpstream) args.Add("--set-upstream");
        args.AddRange(["--", remote, $"refs/heads/{branch}:refs/heads/{branch}"]);
        return Result(await GitAsync(token, args.ToArray(), 65536));
    }, token);
}
