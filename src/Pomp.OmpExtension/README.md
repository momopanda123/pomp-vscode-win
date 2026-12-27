# Pomp.OmpExtension

The engine-side extensions and skills for POMP in VS Code. The bundled engine loads the TypeScript modules directly.
Run `npm ci --ignore-scripts` and `npm run build:vendor` in this directory before packaging. Ship
`vendor/rule-deps.mjs` and `vendor/LICENSES.md` alongside the extensions, helpers, skills, catalog and manifest.

| Piece | File | What it does |
|---|---|---|
| **pomp-context** extension | `extensions/pomp-context.ts` | Announces the selected folder and optional .NET solution. Describes only enabled, offered tools. `/pomp-status`, `/vs-status` and `/pomp-context` show workspace and editor status. |
| **pre-edit** hook | `extensions/pre-edit.ts` | Denies engine disk edits by default. `/pomp-guard` shows the active policy. |
| **role-guard** | `extensions/role-guard.ts` | `before_subagent_spawn` handler: omp's own subagents run neither a built-in role the user turned off in POMP nor a role (or model override) with an Antigravity model. Role files and switches come from the isolated VS Code profile. Loaded in every chat, also with the rest of the package off. |
| **stop-guard** | `extensions/stop-guard.ts` | Tells the host which files a tool is about to change (`pomp-write-hold`, a hidden confirm) and when it is done (`pomp-write-done:`), so that a stop can lock them before omp writes. The host declines a call that comes during the stop. Loaded in every chat, also with the rest of the package off. |
| **google-ai-ultra-usage** | `extensions/google-ai-ultra-usage.ts` | Not in the manifest: the host loads it for `omp usage --json` only. Wraps omp's Google AI Ultra reader to mark the shared monthly limit, report a refused sign-in (401/403) and pass on a cancellation. |
| **live-edits** | `extensions/live-edits.ts` | Reports changes made by permitted engine edits, including the application of staged AST edits. VS Code does not use reload suppression or rewrite old content on disk. |
| **network** hook | `extensions/network.ts` | With `POMP_NETWORK=block`, blocks recognized network tool calls and URL reads in addition to the host overlay. Not a shell/MCP network sandbox. |
| **verify-gate** | `extensions/verify-gate.ts` | With `POMP_VERIFY_GATE=1` (default), reminds the agent once to verify unverified source edits, including in folder-only workspaces. Disk builds do not verify unsaved buffers. |
| **untrusted-content** | `extensions/untrusted-content.ts` | `tool_result` hook that labels web/MCP/browser results as external data (one passive line outside the result; the result text is untouched). |
| **compaction-context** | `extensions/compaction-context.ts` | Adds workspace, solution, unsaved buffers and denied approvals to compaction summaries. |
| **plan-guard** | `extensions/plan-guard.ts` | The plan-only turn: the `pomp-plan` command (the chat lists it as `/plan`), the `enter_plan_only` tool (the model puts the turn it is in under the same guard) and the `tool_call` guard. During that run only reading, searching, the web, `todo` and read-only host tools are allowed; everything else is refused with a short reason. Only the end of the run (or a new/switched session, or a two-hour ceiling) lifts it; no tool or command does. A cooperative filter, not an OS sandbox. |
| **plan-edits** | `extensions/plan-edits.ts` | The `pomp-plan-note` command: the host sends what the user changed in Workflow (Work > Progress). The note reaches the main agent once, with its next tool result while it works (`tool_result` additional context) or before its next run (`before_agent_start` hidden message), and tells it to keep the plan as it is now instead of writing back the plan it remembers. |
| **commands** | `extensions/commands.ts` | The `pomp-map`, `pomp-review` and `pomp-max` commands (their texts name only host tools the conversation can call; `/pomp-map` refuses without `build_codebase_context`); a `tool_call` hook that tells the host (hidden notice `pomp-review-reporter:`, sent over the main conversation's channel) which agent makes each `report_review_findings` call, so Work › 코드 점검 shows who reported a finding. Never blocks a tool. |
| **feedback-guard** | `extensions/feedback-guard.ts` | Only the main conversation can call `present_case_feedback` and `request_goal_run`. |
| **features-guidance** | `extensions/features-guidance.ts` | Explains `/plan`, `/goal`, Work > Progress and where to save POMP skills. Names only available tools: `manage_knowledge` for requested knowledge edits, `propose_knowledge` for suggestions pending review, `enter_plan_only` and `request_goal_run` for plan and goal requests. |
| **reply-style** | `extensions/reply-style.ts` | While a built-in style skill is on (`chat-style`, `fluent-korean`; listed in the engine's `<skills>` block; Tools › Skills switches it off), appends its instructions to the main agent's system prompt, because a style rule is not a task the model matches by description. A user's own `.pomp/skills/<name>/SKILL.md` (project, then home) wins over the built-in file. |
| **local-models** | `extensions/local-models.ts` | Registers the model servers saved in the account tab (name, address, optional key and the API format the server speaks: `openai-completions` by default, `openai-responses` or `anthropic-messages`; the host passes them as `POMP_LOCAL_MODELS`) as providers `local-...` whose models are the server's `/models` (or `/v1/models`) list, read at start and again on `/pomp-local-models <request id>` (the host asks before it reads a model list; the answer is a `pomp-local-models-result:` notification), which replaces the list with what the server lists now. A server whose format this module does not know is left out. omp's own model cache is not used, so a model the server dropped (another PC signed out of that provider) goes at once; a server that does not answer keeps its list. A row that describes itself (omp's auth gateway, used by another PC's model sharing: `display_name`, `input_modalities`, `context_length`, `max_output_tokens`) keeps its name, image input and limits; other rows get 128K context and 32K output. A shared row thinks with the efforts the sharing PC lists for it (`reasoning_efforts`, which that PC's POMP adds to the list it sends; empty means no thinking), which also covers a model that PC found at run time and no catalog here knows; a gateway row without that list (`provider/id` owned by that provider) thinks like the model in omp's own catalog (`getBundledModel`). Either way the efforts go as plain `reasoning_effort` values, which the gateway encodes for the provider; other rows think only when they say `reasoning`. Rows named `provider/id` move omp's own default for that provider (`DEFAULT_MODEL_PER_PROVIDER`) to the front, so an engine without a chosen model starts on it instead of the list's first, possibly retired, model. Shared servers use HTTPS with a pinned certificate the host passes as `NODE_EXTRA_CA_CERTS`. |
| **provider-meta** | `extensions/provider-meta.ts` | `pomp-provider-meta` reports shared credentials, key-only entries, self-hosted servers and the environment variables the running omp reads (`keyVariables`). An unreadable catalog is unavailable, not a request to remove all keys. With `POMP_SETUP_BASE_URL` it registers a placeholder model so the sign-in helper can start before the first sign-in. |
| **time-context** | `extensions/time-context.ts` | Announces the local date/time and zone as a hidden message, re-sent only when the day changes. |
| **case-review** skill | `skills/case-review/SKILL.md` | Tells the model when and how to show cases as comment cards with `present_case_feedback` (per-case comment, optional workspace image or Mermaid diagram, then wait for the user's comments). The user can also call it as `/skill:case-review`. |
| **vs-project** skill | `skills/vs-project/SKILL.md` | Lazily loaded knowledge: SDK-style vs legacy csproj, TFMs, LangVersion, Nullable, MSBuild props/items, `Directory.Build.props`, NuGet, `.sln`/`.slnx`, VSIX basics. Only its name + description sit in the system prompt; the body is read on demand (`read skill://vs-project`). |
| shared helpers | `lib/vs-state.ts`, `lib/tool-targets.ts`, `lib/announce.ts` | `vs-state.json` reader, Windows path matching, extraction of target files from tool input, on-change hidden-message announcements. |
| manifest | `package.json` | `omp.extensions` lists the extension modules in load order. |

**Command names.** Chat routes commands such as `/plan` and `/vs-status` to `pomp-plan` and `pomp-context`. `/permissions` is the permission-mode picker; use `/pomp-permissions` to inspect project policy.

## Loading and workspace state

The host starts the bundled engine with the selected workspace as `--cwd`. `package.json` lists the chat modules in load order.
`extensions/native-worker.ts` is loaded separately for private workers. The host provides the supported tools in `POMP_HOST_TOOLS`;
a conversation can call only those that are also enabled for its role. The presence of a solution file does not grant a tool.

With `POMP_HOST_KIND=vscode`, `POMP_SOLUTION_ROOT` is the selected folder, whether or not it contains a `.sln` or `.slnx`.
Shared project rules, roles and skills remain in `.pomp`. Conversation state, chat tabs and draw.io baselines use
`.pomp/local/vscode` (`POMP_LOCAL_SUBDIR=vscode`). The host supplies isolated `POMP_USER_HOME`, `POMP_DATA_DIR`,
`PI_CODING_AGENT_DIR` and `POMP_USER_TEAMS_DIR` paths. Do not copy desktop profile data into them.

## Chat edit decisions

When the host exposes Q&A as ON, each new user request starts without an edit decision. The model can read and search first. `choose_edit_plan` then sends its proposed approaches, a free-text row and a **Make no changes** option to the ordinary chat `select` dialog. The free-text row opens an `input` dialog for the user's own plan; leaving it empty or cancelling it returns to the list. Only an exact selection returned by the `select` dialog, or the text entered in that `input` dialog, admits changes in a later tool batch. A text reply, an `ask` result, an approval, a dismissed card or an old session's choice is not an edit decision.

The gate covers engine file edits (including mutating LSP operations and applying a staged `ast_edit` with `resolve`) and host tools that edit a buffer or change project files. It also covers the host's `delegate_task` and `run_team`, whose workers may edit files, except in a read-only request. Builds, tests, Git, shell/eval, the engine's own `task`, screen control and MCP calls do not trigger an edit card; the model must not use them to change files before a selection. The card needs no project-policy rule. Neither choosing a plan nor turning Q&A off overrides the disk edit policy or normal permissions.

A confirmed `/goal` runs in chat with the same Q&A and permission rules. Fresh progress on unfinished tasks can trigger up to six follow-up runs, subject to the optional token budget.

Q&A is about code changes only. In both states the system prompt tells the model not to ask whether to use a tool, run a command or control the screen: the enabled tools and the permission mode decide that, and the host raises the approval cards.

## Editing policy

Saved and new files are edited on disk. For a file with unsaved changes, use `read_buffer` followed by `edit_buffer_hashline`: the host asks for approval before applying the change to the live buffer and does not save the file.

- **Deny**: VS Code blocks direct `edit`, `write`, `apply_patch`, `ast_edit`, staged application (`resolve`) and mutating `lsp` calls. Internal message writes and read-only language-server queries are not disk edits.
- **Guarded** (default, `POMP_DISK_EDIT_POLICY=guarded`): each mutation, including `resolve`, waits for a live editor refresh. The guard blocks missing or malformed `vs-state.json`, another workspace root or generation, invalid timestamps, snapshots older than four seconds by default (`POMP_VS_STATE_MAX_AGE_MS`), and matching unsaved documents. If another file gets unsaved changes during approval, request the edit again. Staged application and workspace-wide LSP operations can affect files outside the named targets, so they require all buffers to be clean. Neither policy applies inside the working copy of an isolated team or a native worker.
- VS Code ignores legacy `POMP_PRE_EDIT_MODE` settings. This is a cooperative tool filter, not an OS sandbox: shell, MCP and other execution tools have separate permissions.

## Required guard and optional project policy

The guard blocks direct edits to knowledge and local state files in the workspace and isolated copies, including both `.pomp/local` and `.pomp/local/vscode`, as well as user knowledge stores. It applies even without `.pomp/permissions.json`.

Without a policy file, other tools follow normal approvals. With the file, unmatched tools are denied; the POMP host also checks the rules before and after approval. The guard reads the file on every tool call, so a saved change applies from the next call without a restart. Every tool is called under its own name (the host runs omp with `tools.commands: false`) and is judged by that name. `ast_edit` only stages its change, and that call is the one the rules judge; omp's `resolve` (apply) and `reject` (discard) add nothing to it and need no rule of their own. Existing user policy files are never overwritten or widened automatically. `/pomp-permissions` remains a read-only status command.

Inspect `examples/permissions.readonly.json` for a small host read/search allowlist. Copy it yourself into the target workspace's `.pomp/permissions.json`, adapting paths and tools only after review. Do not replace an existing policy blindly. The example allows no shell/process execution, native raw writes, external plugins or arbitrary new tool names. Existing policies with `requireReviewedEdits: true` block writes and execution even under a wildcard allow rule; `run_team` passes only for a read-only request. This cooperative tool filter is not an OS filesystem/network sandbox.

`schemas/permissions.schema.json` supplies a standalone JSON Schema for editor association. Runtime path containment and symlink checks remain authoritative; schema validation alone does not authorize an action.
