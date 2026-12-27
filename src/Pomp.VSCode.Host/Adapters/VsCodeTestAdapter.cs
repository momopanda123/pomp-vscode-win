using System.Globalization;
using System.Xml;
using System.Xml.Linq;
using Pomp.Adapters;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Adapters;

internal sealed class VsCodeTestAdapter(WorkspaceRpc rpc, DotNetWorkspace workspace, VsCodeTasks tasks) : ITestAdapter
{
    public async Task<TestListResult> ListTestsAsync(string? projectName, CancellationToken token)
    {
        var approved = tasks.Approved;
        if (approved.Plan.Task is string task) return new() { TaskSelector = "task:" + task };
        var result = new TestListResult();
        try
        {
            foreach (var path in approved.TestProjects)
            {
                var test = await workspace.Cli.RunAsync("dotnet", ["test", workspace.Verify(path), "--list-tests", "--nologo", "--verbosity", "quiet"], token, timeoutSeconds: 600);
                if (test.ExitCode != 0 || test.Truncated) { result.Errors.Add(test.Truncated ? "Test discovery output was truncated." : test.Combined); continue; }
                bool listing = false;
                using var reader = new StringReader(test.Output);
                while (reader.ReadLine() is { } line)
                {
                    if (line.Contains("The following Tests are available", StringComparison.OrdinalIgnoreCase)) { listing = true; continue; }
                    if (line.Length == 0) continue;
                    if (!char.IsWhiteSpace(line[0])) listing = false;
                    if (listing && !string.IsNullOrWhiteSpace(line)) result.Tests.Add(new() { Project = Path.GetFileNameWithoutExtension(path), FullyQualifiedName = line.Trim() });
                }
            }
        }
        catch (Exception ex) when (ex is NotSupportedException or InvalidOperationException or ArgumentException or IOException or TimeoutException or XmlException) { result.Errors.Add(ex.Message); }
        return result;
    }

    public async Task<TestRunResult> RunTestsAsync(TestRunRequest request, CancellationToken token)
    {
        var result = new TestRunResult();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        var timeout = Math.Clamp(request.TimeoutSeconds, 1, 3600);
        deadline.CancelAfter(TimeSpan.FromSeconds(timeout));
        DirectoryInfo? directory = null;
        var approved = tasks.Approved;
        result.TaskName = approved.Plan.Task;
        try
        {
            using var turn = await tasks.EnterAsync(null, deadline.Token);
            if (result.TaskName != null)
            {
                var outcome = await rpc.CallAsync<TaskOutcome>("tests.run", new { target = request.ProjectName, approved.Plan.Signature },
                    deadline.Token, TimeSpan.FromSeconds(timeout + 20));
                result.TaskExitCode = outcome.ExitCode;
                result.Error = outcome.Error ?? (outcome.ExitCode == null ? "Test task ended without an exit code." : null);
                return result;
            }
            directory = Directory.CreateTempSubdirectory("pomp-trx-");
            foreach (var path in approved.TestProjects)
            {
                var output = directory.CreateSubdirectory(Guid.NewGuid().ToString("N"));
                var args = new List<string> { "test", workspace.Verify(path), "--nologo", "--logger", "trx", "--results-directory", output.FullName };
                if (!string.IsNullOrWhiteSpace(request.Filter)) args.AddRange(["--filter", request.Filter]);
                var test = await workspace.Cli.RunAsync("dotnet", args, deadline.Token, 16384, timeout, tail: true);
                result.OutputTail = test.Combined;
                int failedBefore = result.Failed;
                foreach (var file in output.EnumerateFiles("*.trx")) ParseTrx(file.FullName, Path.GetFileNameWithoutExtension(path), result);
                if (test.ExitCode != 0 && failedBefore == result.Failed) { result.Error = "dotnet test failed: " + result.OutputTail; return result; }
            }
            if (result.Total == 0) result.Error = "No matching tests produced TRX results.";
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested && deadline.IsCancellationRequested) { result.TimedOut = true; }
        catch (TimeoutException) { result.TimedOut = true; }
        catch (Exception ex) when (ex is NotSupportedException or InvalidOperationException or ArgumentException or IOException or XmlException) { result.Error = ex.Message; }
        finally { directory?.Delete(recursive: true); }
        return result;
    }

    private sealed record TaskOutcome(int? ExitCode, string? Error);

    internal static void ParseTrx(string path, string project, TestRunResult result)
    {
        using var reader = XmlReader.Create(path, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 64 * 1024 * 1024 });
        while (reader.Read())
        {
            if (reader.NodeType != XmlNodeType.Element || reader.LocalName != "UnitTestResult") continue;
            using var subtree = reader.ReadSubtree();
            var row = XElement.Load(subtree);
            string outcome = (string?)row.Attribute("outcome") ?? "Unknown";
            result.Total++;
            if (outcome == "Passed") { result.Passed++; continue; }
            if (outcome is "NotExecuted" or "Skipped" or "Inconclusive") result.Skipped++;
            else result.Failed++;
            if (result.Results.Count >= 200) continue;
            result.Results.Add(new()
            {
                Project = project, Name = (string?)row.Attribute("testName") ?? "", Outcome = outcome,
                DurationMs = TimeSpan.TryParse((string?)row.Attribute("duration"), CultureInfo.InvariantCulture, out var duration) ? duration.TotalMilliseconds : null,
                Message = Detail("Message"), StackTrace = Detail("StackTrace"),
            });
            string? Detail(string name) => row.Descendants().FirstOrDefault(e => e.Name.LocalName == name)?.Value is { } text ? text[..Math.Min(4096, text.Length)] : null;
        }
    }
}
