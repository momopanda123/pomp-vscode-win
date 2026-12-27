using System.Text;
using Newtonsoft.Json.Linq;
using Pomp.Hosting;
using Pomp.Ui;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Hosting;

internal sealed partial class WorkspaceSession
{
    // The extension, not the Webview, owns scope capture and conversation selection.
    private async Task<object> WorkCommandAsync(string command, JObject args, PompSession session, string sessionId, CancellationToken token)
    {
        void CheckOwner()
        {
            token.ThrowIfCancellationRequested();
            if (session != _host.ActiveSession || session.EditorSessionContext.SessionId != sessionId)
                throw new InvalidOperationException(PompLanguage.Pick("활성 대화가 바뀌었어요.", "The active conversation changed."));
        }
        // The question window lists the saved conversations before the chat has started one.
        if (command == "promptCatalog")
        {
            token.ThrowIfCancellationRequested();
            return new { ok = true, catalog = _host.GetPromptTargetCatalog(_rpc.Root) };
        }
        if (Required(args, "sessionId") != sessionId) throw JsonRpcException.Stale();
        if (args.Properties().Any(p => p.Name switch
        {
            "sessionId" or "text" => p.Value.Type != JTokenType.String,
            "send" or "pickTarget" or "readOnly" => p.Value.Type != JTokenType.Boolean,
            "requestFiles" => p.Value is not JArray { Count: > 0 and <= 500 },
            "editorSnapshot" or "partner" or "target" => p.Value is not JObject,
            _ => true,
        }) || Encoding.UTF8.GetByteCount(args.ToString(Newtonsoft.Json.Formatting.None)) > 1024 * 1024)
            throw JsonRpcException.Invalid(PompLanguage.Pick("작업 요청이 잘못되었거나 너무 커요.", "Invalid or oversized work request."));

        var text = args.Value<string>("text");
        var draft = new ComposerPrefillPayload
        {
            Text = text, ReadOnly = args.Value<bool?>("readOnly"), Send = args.Value<bool>("send"),
            PickTarget = args.Value<bool>("pickTarget"), AppendRequestFiles = command == "addContextFiles",
        };
        if (args["target"] is JObject recipient)
        {
            var target = new ComposerPrefillTarget { Kind = Required(recipient, "kind"), Id = Required(recipient, "id") };
            if (draft.PickTarget || args["partner"] != null || !session.ListEditorSendTargets(0).Any(t => t.Kind == target.Kind && t.Id == target.Id))
                throw JsonRpcException.Invalid(PompLanguage.Pick("보낼 에이전트나 팀을 다시 선택하세요.", "Select the agent or team again."));
            draft.Target = target;
        }
        if (text?.TrimStart().StartsWith('/') == true || draft.Send && string.IsNullOrWhiteSpace(text))
            throw JsonRpcException.Invalid(PompLanguage.Pick("이 범위에 대해 명령어가 아닌 일반 문장으로 질문해 주세요.", "Send a plain-language question for this scope."));
        if (command is "addContextFiles" or "addReferences" && (draft.Send || draft.PickTarget || draft.ReadOnly != null || text != null || args["partner"] != null || draft.Target != null))
            throw JsonRpcException.Invalid(PompLanguage.Pick("컨텍스트를 추가할 때 메시지를 보내거나 보낼 대상을 바꿀 수 없어요.", "Adding context cannot send or redirect a message."));
        var targets = new List<ComposerPrefillFile>();
        if (args["editorSnapshot"] is JObject snapshot)
        {
            if (command != "editorRequest" || args["requestFiles"] != null || snapshot["line"]?.Type != JTokenType.Integer ||
                snapshot["column"]?.Type != JTokenType.Integer || snapshot.Value<int>("line") < 1 || snapshot.Value<int>("column") < 1)
                throw JsonRpcException.Invalid(PompLanguage.Pick("편집기 내용이 올바르지 않아요.", "Invalid editor snapshot."));
            var path = snapshot["filePath"] == null ? null : _rpc.Resolve(Required(snapshot, "filePath"));
            session.RequireEditorRead(path, _rpc.Root);
            draft.IncludeEditorContext = true;
            draft.EditorSnapshot = PompSession.FormatEditorSnapshot(path, snapshot.Value<int>("line"), snapshot.Value<int>("column"), Required(snapshot, "excerpt"));
            if (draft.EditorSnapshot.Length > 200000) throw JsonRpcException.Invalid(PompLanguage.Pick("편집기 내용이 너무 커요.", "Editor snapshot is too large."));
        }
        else
        {
            if (args["requestFiles"] is not JArray files) throw JsonRpcException.Invalid(PompLanguage.Pick("작업 대상을 선택하세요.", "Select a work target."));
            var parsed = PompSession.ParseWorkTargets(files);
            foreach (var item in parsed)
            {
                // Only a code range has to be in the workspace.
                var path = item.Range == null && item.ProjectPath == null ? _rpc.Choose(item.Path) : _rpc.Resolve(item.Path);
                var project = item.ProjectPath == null ? null : _rpc.Resolve(item.ProjectPath);
                if (item.Range is { Fingerprint: null } || (item.Kind switch
                {
                    "folder" => !Directory.Exists(path),
                    "solution" => !Path.Exists(path), // Also an opened folder: the whole workspace.
                    _ => !File.Exists(path),
                }))
                    throw JsonRpcException.Invalid(PompLanguage.Pick("코드 범위가 바뀌었거나 확인할 수 없어요. 대상을 다시 선택해 주세요.", "Select an existing target with its original range fingerprint."));
                // Core knows a folder that stands for the whole workspace by its trailing separator.
                if (item.Kind == "solution" && Directory.Exists(path)) path = Path.TrimEndingDirectorySeparator(path) + Path.DirectorySeparatorChar;
                targets.Add(new ComposerPrefillFile { FullPath = path, Path = _rpc.Guard.ToDisplayPath(path).Replace('\\', '/'),
                    ProjectPath = project, Range = item.Range, Strict = item.Strict, Kind = item.Kind });
            }
            if (targets.Any(t => t.Kind == "project" || t.ProjectPath != null))
            {
                var info = await _adapters.Solution.GetSolutionInfoAsync(token);
                var projects = info?.Projects.Select(p => p.Path).ToHashSet(StringComparer.OrdinalIgnoreCase);
                foreach (var item in targets)
                    if (item.Kind == "project" && projects?.Contains(item.FullPath) != true ||
                        item.ProjectPath != null && projects?.Contains(item.ProjectPath) != true)
                        throw JsonRpcException.Invalid(PompLanguage.Pick("선택한 작업 영역에 없는 프로젝트예요.", "The project is not in the selected workspace."));
            }
            CheckOwner();
            var buffers = await session.ReadWorkTargetRangesAsync(targets, token);
            if (command == "addReferences") AddReferences(draft, targets, buffers);
            else draft.RequestFiles = targets;
        }
        CheckOwner();
        if (args["partner"] is JObject partner)
        {
            if (draft.PickTarget || string.IsNullOrWhiteSpace(text) || text.Length > 2000)
                throw JsonRpcException.Invalid(PompLanguage.Pick("질문을 보낼 대상이 올바르지 않아요.", "Invalid question destination."));
            var kind = Required(partner, "kind");
            var id = Required(partner, "id");
            var startNew = partner["startNew"] is JValue { Value: true };
            var requested = startNew ? null : Required(partner, "sessionId");
            var catalog = _host.GetPromptTargetCatalog(_rpc.Root);
            if (startNew && partner["sessionId"] != null || !catalog.SessionsByAgentKey.TryGetValue(PromptTargetCatalog.AgentKey(kind, id), out var options) ||
                !options.Any(option => option.IsNew == startNew && option.SessionId == requested))
                throw JsonRpcException.Invalid(PompLanguage.Pick("대화를 다시 선택하세요.", "Select the conversation again."));
            PompSession.ValidateEditorQuestion(text, targets, draft);
            CheckOwner();
            session = await _host.SelectPromptSessionAsync(kind, id, requested, startNew, token);
            sessionId = session.EditorSessionContext.SessionId;
            if (sessionId.Length == 0 || !startNew && sessionId != requested) throw JsonRpcException.Invalid(PompLanguage.Pick("대화를 선택하지 못했어요.", "Conversation selection failed."));
            CheckOwner();
        }
        draft.SessionId = sessionId;
        return new { ok = session.PrefillComposer(draft), sessionId };
    }

    private static void AddReferences(ComposerPrefillPayload draft, List<ComposerPrefillFile> targets, IReadOnlyDictionary<string, string> buffers)
    {
        var order = new StringBuilder(targets.Count);
        var remaining = 1024 * 1024;
        foreach (var target in targets)
        {
            if (target.Range is not { } range)
            {
                if (target.Kind != null) throw JsonRpcException.Invalid(PompLanguage.Pick("참조할 파일이나 코드를 선택하세요. 프로젝트나 폴더는 참조할 수 없어요.", "Choose files or code, not a project or folder, as references."));
                (draft.Files ??= []).Add(target);
                order.Append('f');
                continue;
            }
            var text = buffers[target.FullPath];
            if (!range.TryResolve(text, out var start, out var length) || length > CodeReference.MaxTextLength || (remaining -= length) < 0)
                throw JsonRpcException.Invalid(PompLanguage.Pick("더 작은 범위의 최신 코드를 다시 선택하세요.", "Select a smaller, current code reference."));
            (draft.CodeReferences ??= []).Add(new CodeReference
            {
                Path = target.Path, ProjectPath = target.ProjectPath, StartLine = range.StartLine + 1,
                EndLine = range.EndLine + (range.EndColumn == 0 ? 0 : 1), Text = text.Substring(start, length),
            });
            order.Append('c');
        }
        if (draft.Files != null && draft.CodeReferences != null) draft.ReferenceOrder = order.ToString();
    }
}
