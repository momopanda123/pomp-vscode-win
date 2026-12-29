# POMP for VS Code Host JSON-RPC Protocol (v1)

## Transport

- Full-duplex bidirectional JSON-RPC 2.0 over stdio using **NDJSON** (one compact UTF-8 JSON object per `\n` line, no BOM).
- `stdout` is strictly protocol-only. `Pomp.VSCode.Host` redirects `Console.Out` to `Console.Error` at startup after capturing the raw stdout protocol stream.
- `stderr` carries only crash reports and library output. Log lines are `host/log` notifications; the extension adds the time and writes them to the VS Code `POMP` output channel and `globalStorage/data/logs/pomp-vscode.log` (rolls over at 2 MB). Debug lines need `POMP_LOG_DEBUG=1`.
- Concurrency: Both endpoints MUST handle inbound requests while awaiting outbound requests (full-duplex).
- Cancellation: Notification `{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":<id>}}`.
- Parent liveness: Host takes `--parent-pid <pid>` and monitors both stdin EOF and parent process exit. On either event, host cancels all pending RPCs, disposes `PompConversationHost` (closing Windows Job Object -> killing `omp.exe`), and exits cleanly.
- Root generation: `host/initialize` and `host/setWorkspace` establish a nonnegative integer `rootGeneration`, strictly increasing within one host process. Every workspace-scoped call or notification includes that number in its **outer params object**, not inside `message`, `payload` or `filter`. Missing or invalid generations fail with `-32602`; stale requests fail with `-32001` at the host or `-32801` at the extension. Stale notifications are ignored. Returning to an earlier folder does not restore its old generation.
- Process-level `host/ping`, `host/engineVersion`, `host/composerIme`, `host/editorPointer`, `host/clipboard`, `host/shutdown`, `host/log` and `$/cancelRequest` do not require a workspace generation. Optional values may be omitted rather than encoded as `null`.
- Workspace Trust: When `isTrusted: false`, host MUST NOT launch `omp.exe` or execute workspace tools.

## Extension -> Host Methods

1. `host/initialize`
   - Params:
     ```json
     {
       "protocolVersion": 1,
       "extensionVersion": "0.8.1",
       "vscodeVersion": "1.100.0",
       "extensionDirectory": "C:\\...\\bundled",
       "dataDirectory": "C:\\...\\globalStorage\\data",
       "profileDirectory": "C:\\...\\globalStorage\\profile",
       "workspaceRoot": "C:\\...\\repo",
       "workspaceRoots": ["C:\\...\\repo"],
       "rootGeneration": 1,
       "isTrusted": true,
       "settings": { ... },
       "capabilities": ["editor", "buffers", "diagnostics", "bookmarks", "liveEdits", "inline", "build", "tests", "git", "debugger", "output", "dotnet", "workTargets"]
     }
     ```
   - Result:
     ```json
     {
       "protocolVersion": 1,
       "hostVersion": "0.8.1",
       "singleWriterLockAcquired": true,
       "supportedTools": ["get_editor_context", "read_buffer", "edit_buffer_hashline"],
       "capabilities": ["chat", "buffers", "diagnostics", "liveEdits", "bookmarks", "inline", "build", "tests", "git", "debugger", "output", "dotnet", "workTargets", "knowledge", "teams", "acp", "workflows", "mcp", "remote", "computer"],
       "pid": 12345
     }
     ```
   - `singleWriterLockAcquired` is required. A selected, trusted workspace is usable only when `singleWriterLockAcquired` is true. Failures may include `lockWarning?: string` and `lockHeld?: true` (another window has the lock). `windowProcessId` is the process that owns the VS Code windows. Without a folder the root is `data/workspace`; when that is held, the extension asks for `data/workspace-2` and so on. Untrusted or rootless sessions have no writer lock.
2. `host/ping` `{ echo?: string }` -> `{ echo?: string, pid: number, uptimeMs: number, workingSetBytes: number, engineState: string }`
3. `host/engineVersion` `{}` -> `{ found: boolean, source?: string, version?: string, path?: string, error?: string }`. A configured path that does not exist gives `found: false` with `error`, even when the PC has another omp, because a start refuses it too.
4. `host/setWorkspace` `{ workspaceRoot: string | null, workspaceRoots: string[], rootGeneration: number, isTrusted: boolean }` -> `{ ok: boolean, rootGeneration: number, engineState: string, singleWriterLockAcquired: boolean, lockHeld?: boolean, lockWarning?: string }`
5. `host/updateSettings` `{ settings: VsCodePompSettings, rootGeneration: number }` -> `{ ok: boolean, restarted: boolean }`. The values apply at once; a launch setting restarts the engine after 750 ms without another change. The extension sends changes received during initialization or folder switching before advertising readiness.
6. `host/uiAttached` `{ attached: boolean, rootGeneration: number }` -> `{ ok: boolean }` (The first attachment starts the engine, unless an enabled messenger connection already did. Detaching does NOT dispose conversations or engine.)
7. `host/uiMessage` `{ message: { type: string, id?: string, payload?: object }, chosen?: string[], rootGeneration: number }` -> `{ accepted: boolean }` (Forwards validated Webview -> Host message to `IUiChannel`. `chosen` names the whole files and folders of its `requestFiles` that the user picked, which may be outside the root.)
8. `host/inlineComplete` takes `{ prefix, suffix, line, character }` (one-based VS Code caret) plus the common source `{ rootGeneration, sessionId, filePath, uri, documentId, documentVersion, languageId }`. Returns `{ sessionId, completion?, error? }`. The document holds at most 2,000,000 UTF-16 units and must still be the same when the answer arrives.
9. `host/inlineCaption` takes the same source plus `exactText` (at most 6,000 UTF-16 units) and its UTF-16 `position`. Returns `{ sessionId, summary?, error? }`. The document is compared when the excerpt is sent, not when the answer arrives: the extension follows the declaration through edits.
10. `host/declarations` `{ filePath, languageId, text, rootGeneration }` -> `{ declarations?: { name, isType, start, length }[] }`. Type and member declarations of the given text (at most 500,000 UTF-16 units), by UTF-16 offsets; absent when no scanner reads the file. `plaintext` leaves the choice of the scanner to the file name.
11. `host/command` `{ command: string, args?: object, rootGeneration: number }` -> `{ ok: boolean, error?: string }`
    - Commands: `newConversation`, `addContextFiles`, `sinceLastInput` (`milliseconds` since the last key or mouse input in any window), `includeEditorContext`, `restartEngine`, `listPermissions`, `revokePermissions`.
    - Native extension commands only. `editorRequest`, `requestFiles`, `addContextFiles`, `addReferences` and `promptCatalog` require the captured active `sessionId` and current outer `rootGeneration`. Require `host/hello.workTargets === true` before using these commands. A missing capability, bad scope, stale identity or oversized argument rejects the operation; never substitute the active editor or a whole file.
    - On first use wait for both `host/hello` and the first active ID (`host/status` or `session/info`), in either order. A failed `bridge/state` with `setupRequired` directs the user to model setup. Local reference insertion remains available without a model. A detached page cannot finish a previous page's question.
    - `requestFiles` is an ordered array of 1–500 `{path,kind?,range?,projectPath?,strict?}` targets. Absolute local paths and descriptors must belong to the selected root. No kind means a physical file, even for a project descriptor. `folder`, `solution` and `project` are distinct scopes. `range` and `symbol` require `{startLine,startColumn,endLine,endColumn,label,fingerprint,symbolId?,symbolKind?,nameLine?,nameColumn?,nameLength?}`. Coordinates are zero-based UTF-16, end exclusive; CRLF is one break, as are CR, LF, NEL, LS and PS. The fingerprint is lowercase SHA-256 of exact UTF-8 selection text **without** EOL normalization, unlike the buffer edit hash.
    - `editorRequest` may instead carry `editorSnapshot: {filePath?,line,column,excerpt}` (one-based caret, no targets). `text`, `send`, `readOnly`, `pickTarget` and `target:{kind:'agent'|'team',id}` (a recipient from `listSendTargets`; not with `pickTarget` or `partner`) control prefill. `strict` is a scope instruction, not authorization. `addContextFiles` appends work targets; `addReferences` converts ranges to checked `codeReferences`, files to reference attachments and preserves mixed `referenceOrder` (`c`/`f`). Neither submits.
    - `listSendTargets` returns `{ok,targets:[{kind,id,title,recent}]}`: up to 7 recent recipients first, then agents and teams by name.
    - `promptCatalog` needs no session and returns `{ok,catalog:{agents,sessionsByAgentKey,activeAgentKey,activeSessionId}}` without switching. Keys are `kind + "\n" + id`. Only confirmation includes `partner:{kind,id,sessionId}` or `partner:{kind,id,startNew:true}`. Revalidate the choice and switch before prefill; no fallback on failure. `pickTarget` is the separate one-message destination picker. The question window is a separate process (`Pomp.VSCode.Prompt.exe`, JSON lines on stdio) that the extension owns; the page only answers `host/themeColors` with `ui/themeColors`, correlated by `requestId`; the page cannot supply work targets through them.
    - Work-command args are limited to 1 MiB UTF-8 JSON, UI frames to 4,000,000 bytes; Core also enforces the final prompt budget. Both bridges check `chat/send` and `chat/steer` ownership and scope. For an explicit refusal the extension returns `error` with `queue_rejected` and the original `clientMessageId`; never synthesize rejection for a timeout, disconnected page, or uncorrelated error.
    - `insertExplorerPaths`/`copyExplorerPaths` take `paths`. `insertCodeReference`/`copyCodeReference`/`addToKnowledge` take `filePath`, `selectedText` and one-based inclusive `startLine`/`endLine`. `knowledgeLines` takes `filePath` and returns `marks`.
    - `host/projectRelations` is a separate generation-scoped method: `{path,direction:'dependencies'|'tests'}`. Reads authorized project descriptors, never evaluates MSBuild or runs a test.
    - `host/pasteFiles` `{}` reads the Windows clipboard (files, else a PNG, else a bitmap). `host/dropFiles` takes `{paths}` or `{files:[{name,size,lastModified,data?}]}` (`data` base64); a file without a path is matched in the workspace, else copied to `.pomp/local/vscode/clipboard/`. Both return `{files:[{path,fullPath}]}` and leave out folders and missing files.
    - `host/chatArea` `{processId,area:{width,height,scale,windowX?,windowY?,pageX?,pageY?},insets?}` -> `{insets?}`: where the chat page is on the screen, for the files dragged onto it. The four positions come from one mouse event, relative to the window and to the page; `insets` are the distances to pass until the next one. `{}` when the chat is hidden. The host answers a drop with `ui/dropPaths`.
    - `host/previewFile` `{path,theme:'light'|'dark'}` -> `{type:'svg'|'html',text}`. `host/focusInput` `{processId}` -> `{clicked,ctrl}` (process-level).
    - `host/composerIme` `{action:'sample'|'hangul'|'latin'|'resume'|'halfwidth',processId}` keeps the Korean input mode of the chat's message field across application switches. No text is sent.
    - `host/editorPointer` `{processId}` -> `{offset,scale} | null`: how far the mouse is to the right of the caret on its line, in physical pixels. Tells clicks on drawn line-end buttons apart.
    - `host/clipboard` `{action:'save'|'restore'}` brackets VS Code's own "Copy Path", the only way to read the Explorer selection for a shortcut.
12. `host/shutdown` `{}` -> `{ ok: boolean, interrupted: boolean }` (`interrupted`: work was in progress)
13. Notification `host/event` `{ kind: "fileSaved" | "diagnosticsChanged" | "activeEditorChanged" | "documentsChanged" | "buildFinished", payload?: object, rootGeneration: number }`
    - `documentsChanged`, `fileSaved` and `activeEditorChanged` refresh the live editor snapshot used by the disk guard.

## Host -> Extension Notifications

1. `ui/postMessage` `{ rootGeneration: number, message: { type: string, id?: string, payload?: object } }`
2. `ui/postReplay` `{ rootGeneration: number, frames: Array<{ type: string, id?: string, payload?: object }> }`
3. `host/log` `{ level: "debug"|"info"|"warning"|"error", message: string, exception?: string }`
4. `host/status` `{ engineState: string, workspaceRoot?: string, rootGeneration: number, supportedTools: string[], activeSessionId?: string }`
5. `host/showLog` `{ rootGeneration: number }`
6. `host/showSettings` `{ rootGeneration: number }`
7. `host/liveEdit` `{ rootGeneration: number, sessionId: string, taskId: string, title: string, path: string, beforeHash: string, edits?: TextLineEdit[], afterHash?: string, hunks?: { start, line, before, after }[] }`, only while Live or bookmarks are on. With `edits` it announces the `vscode/buffers.applyEdits` request that follows. With `hunks` a tool has changed the file on disk: `start` and the texts count a line break as one character, `line` breaks are before `start`. The extension records the change once the document holds the result. It owns the marks, bookmarks, comparison and revert.
9. `host/backgroundTasks` `{ rootGeneration: number, tasks: Array<{ id: string, title: string, status: string, detail?: string }>, notice?: string }`. An empty `notice` withdraws the previous one.
10. `ui/dropPaths` `{ rootGeneration: number, paths: string[], x: number, y: number }`: files dropped on the chat page, at a place in its own pixels.

10. `host/knowledgeChanged` `{ rootGeneration: number }` invalidates visible editor anchors.

## Host -> Extension Reverse RPC Requests (VS Code API Adapters)

**Every** `vscode/*` request below includes `{ rootGeneration: number }` in addition to the listed parameters, including methods shown with `{}`. `expectedRootGeneration` is a separate pin taken from the approved document snapshot.

1. `vscode/editor.getActiveDocument` `{}` -> `{ path, uri, documentVersion, language, lineCount, caretLine, caretColumn, selectionStartLine, selectionStartColumn, selectionEndLine, selectionEndColumn, selectedText, isDirty } | null`
2. `vscode/editor.getOpenDocuments` `{}` -> `Array<{ path, uri, documentVersion, isActive, isDirty }>`
3. `vscode/editor.openDocument` `{ path: string, line?: number }` -> `{ opened: boolean }`
4. `vscode/editor.executeCommand` `{ commandName: string, arguments?: string }` -> `{ succeeded: boolean, message?: string }`. No arguments; allowed commands: `editor.action.showHover`, `workbench.action.showAllSymbols`, `workbench.action.gotoSymbol`, `workbench.action.focusActiveEditorGroup`, `workbench.actions.view.problems`.
5. `vscode/buffers.read` `{ path: string }` -> `{ path, uri, documentVersion: number, documentId: string, editorEpoch: number, rootGeneration: number, text, contentHash, isOpenInEditor, isDirty, lineEnding } | null`
6. `vscode/buffers.applyEdits` `{ path: string, uri: string, expectedDocumentVersion: number, expectedDocumentId?: string, expectedEditorEpoch?: number, expectedRootGeneration: number, expectedContentHash: string, expectedResultContentHash?: string, expectedWorkspaceRoot: string, edits: TextLineEdit[], undoDescription?: string }` -> `{ applied: boolean, stale: boolean, newContentHash?: string, newDocumentVersion?: number, error?: string }`
   - `documentId` identifies one open document instance, not its file path. `editorEpoch` tracks active editor changes. A changed identity, version, epoch, root or hash rejects the edit. `expectedResultContentHash` binds the proposed text to the approved preview. Hashes are lowercase SHA-256 of WTF-8 after normalizing CRLF and lone CR to LF, preserving Unicode separators.
   - `TextLineEdit` is `{ startLine: number, endLine: number, newLines: string[] }`, one-based inclusive logical lines in the original document. An insertion uses `endLine = startLine - 1`. Applying edits never saves the document.
8. `vscode/solution.getInfo` `{ locationOnly?: boolean }` -> `SolutionInfoDto | null`
9. `vscode/solution.query` `{ query: { rootPath?: string, pattern?: string, maxDepth?: number, maxResults?: number, includeFiles?: boolean } }` -> `SolutionNodeDto[]`
10. `vscode/diagnostics.read` `{ filter: { filePath?: string, project?: string, severities?: string[], maxResults?: number, workspaceOnly?: boolean, orderByLocation?: boolean } }` -> `ErrorListItemDto[]`. Filter by project or folder name and optionally order by file, line and column before truncation (maximum 20,000).
11. `vscode/bookmarks.list` `{ sessionId: string }` -> `BookmarkInfoDto[]`
12. `vscode/bookmarks.navigate` `{ sessionId: string, file: string, line: number, name?: string }` -> `{ navigated: boolean }`
13. `vscode/bookmarks.add` `{ file: string, line: number, sessionId: string, title?: string }` -> `{ added: boolean, error?: string }`. Opens the file and centers the line without taking the keyboard. Not added without an `error`: the line already has a bookmark.
14. `vscode/build.run` `{ target?: string, signature?: string, project?: string, configuration?: string, platform?: string }` -> `BuildResultDto`. The host first polls `vscode/build.state` `{}` -> `{ running: boolean, starting: boolean }` until nothing builds. A task needs a matching approval signature, a .NET build needs a concrete project or solution. `errors` lists up to 100 diagnostics, errors first.
15. `vscode/output.readPane` `{ paneName: string, maxLines: number }` -> `{ text: string | null }`
16. `vscode/debugger.listBreakpoints` `{ filePath?: string }` -> `BreakpointInfoDto[]`
17. `vscode/debugger.addBreakpoint` `({ file: string, line: number } | { functionName: string }) & { condition?: string, hitCount?: number, logMessage?: string, conditionWhenChanged?: false, hitCountMode?: "equal", breakWhenLogged?: false }` -> `BreakpointInfoDto`
18. `vscode/debugger.removeBreakpoint` `{ file: string, line: number }` -> `{ removed: boolean }`
19. `vscode/debugger.setBreakpointEnabled` `{ file: string, line: number, enabled: boolean }` -> `{ updated: boolean }`
20. `vscode/debugger.getDebugState` `{ maxFrames: number, includeLocals: boolean }` -> `DebugStateDto`
21. `vscode/debugger.control` `{ action: string }` -> `DebugStateDto`
22. `vscode/ui.pickFiles` `{ initialDirectory?: string, title?: string, canSelectMany: boolean, filters?: Record<string, string[]> }` -> `{ files: string[] }`
23. `vscode/ui.openExternal` `{ url: string }` -> `{ opened: boolean }`
24. `vscode/ui.showPreview` `{ path: string }` -> `{ shown: boolean }`
25. (removed) The host moves files to the Recycle Bin itself.
26. `vscode/languages.sources` `{ path?: string }` -> `{ files: Array<{path: string, languageId: string, open: boolean}>, limited: boolean }`. `vscode/buffers.read` may also return the live `languageId`.
27. `vscode/tasks.list` `{}` -> `{ language?, build, test }` with configured task, count and selectors per group.
28. `vscode/tasks.resolve` `{ operation: 'build'|'test', target?: string }` -> `{ runner: 'task'|'dotnet', project?, task?, signature?, command? }`. The command is for approval only.
29. `vscode/tests.run` `{ target?: string, signature: string }` -> `{ succeeded: boolean, exitCode?: number, summary?: string, error?: string }`.
30. `vscode/symbols.find` `{query,limit}` returns location references, not work targets. `null` permits indexed fallback, unlike an empty result.
31. `vscode/symbols.resolve` `{path,fingerprint,ranges}` verifies the exact authorized document and returns one ordered range per unambiguous declaration, or `null`. Project-specific identity not proven by the public API fails closed.
32. `vscode/symbols.projects` `{limit}` lists .NET descriptors for bounded dependency checks.
33. `vscode/ide.state` `{ view: 'commands'|'run'|'tabs'|'extensions'|'setting'|'tasks'|'debug_configurations', filter?, offset?, key?, runId?, waitSeconds? }`. Lists return `{ items, total, nextOffset? }`. `run` returns `RunView` = `{ runId, kind, label, status: 'running'|'done'|'failed', result?, truncated?, resultLength?, unreadable?, error? }` and waits up to 25 s. `setting` returns JSON texts per scope; values under secret-looking names, `env` and `headers` are withheld.
34. `vscode/ide.plan` `{ action: 'set_setting'|'run_task'|'stop_task'|'start_debugging', key?, value?, target?: 'workspace'|'user', name?, runId? }` -> `{ target, detail, signature }` for the approval. `pomp.*`, `security.*` and `chat.tools.*` settings are refused.
35. `vscode/ide.apply` takes the same change with its `signature`, and fails when what the plan showed has changed. Returns the setting or a `RunView`.
36. `vscode/commands.run` `{ command: string, args: unknown[] }` -> `RunView` after at most 10 s. A command, task or launch that takes longer stays readable through `ide.state`.
