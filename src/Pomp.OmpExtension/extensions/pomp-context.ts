/**
 * pomp-context (resident omp extension).
 *
 * Active only under POMP.
 *  1. Appends a short "VS Code host" section to the main agent's system prompt. The text depends only on the guard
 *     mode and on the host tools this session can call (offered in `POMP_HOST_TOOLS` and enabled in the session), never
 *     names another, and is identical for identical tool sets (keeps the provider prompt-cache prefix stable).
 *  2. Announces the workspace and optional .NET solution once per session and again when either changes.
 *     The announcement is a hidden custom message; whether it was already sent is derived
 *     from the session history, so the handler stays stateless and safe to re-run.
 *  3. Places this request's project and user rules before reference knowledge in the main
 *     system prompt. Rule text is never appended to conversation history.
 *
 * Volatile data (active file, selection, dirty flags) is deliberately NOT injected here: the
 * host puts the editor summary into the prompt itself, and `get_editor_context` covers the rest.
 */
import path from "node:path";
import { acceptsNoArguments } from "../lib/status-command.ts";
import { loadRules, scanRules, RULE_MARKER } from "../lib/project-rules.ts";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import {
	buildDirtyIndex,
	callableHostTools,
	diskEditPolicy,
	isPompHost,
	isVsCodeHost,
	offeredHostTools,
	pick,
	readVsState,
	type DiskEditPolicy,
	type VsState,
} from "../lib/vs-state.ts";

/** Marker heading; also used to keep the system-prompt edit idempotent. */
export const GUIDANCE_MARKER = "## VS Code host (pomp)";

/**
 * Guidance text. A pure function of the guard mode and of the *set* of host tools the session can call (the order does not
 * matter), so the provider prompt-cache prefix stays valid. A tool is only named when it is in the set; with none (`POMP_HOST_TOOLS`
 * absent, or an agent conversation whose role lists no host tool) the text names none.
 */
export function guidance(policy: DiskEditPolicy = diskEditPolicy(), tools: ReadonlySet<string> = new Set()): string {
	const has = (name: string): boolean => tools.has(name);
	const bufferRead = has("read_buffer");
	const bufferEdit = bufferRead && has("edit_buffer_hashline");
	const lines = [
		GUIDANCE_MARKER,
		"You run inside VS Code. The selected workspace folder may not contain a .NET solution. Live editor content can differ from disk.",
	];
	if (policy === "deny") {
		lines.push("- Direct disk edits are disabled in VS Code settings, including applying staged edits. Never bypass this with shell commands or external tools.");
	} else if (policy === "guarded") {
		lines.push("- For ordinary changes to saved files and for new files, use the normal disk tools, even if the file is open in VS Code. Use `read` for a disk edit's anchors; editor-buffer tags are not disk tags. Disk edits to files with unsaved changes are blocked. Never bypass a block.");
	} else {
		lines.push("- Never edit the on-disk copy of a file with unsaved editor changes.");
	}
	if (bufferEdit) {
		lines.push(policy === "guarded"
			? "- If the target has unsaved changes, use `read_buffer` and `edit_buffer_hashline` to preserve them; this edits the buffer without saving it. If that fails, ask the user to save that file."
			: "- Use `read_buffer` for current content and anchors, then `edit_buffer_hashline` for an approved buffer edit. It does not save the file. On a conflict, read the buffer again.");
	} else {
		if (bufferRead) lines.push("- `read_buffer` shows current editor content, including unsaved changes.");
		lines.push(policy === "deny"
			? "- This conversation cannot apply buffer edits. Explain the limitation and propose changes for the user to apply."
			: "- If the target has unsaved changes, ask the user to save it first.");
	}
	const facts: string[] = [];
	if (has("run_terminal") && has("terminal_status")) facts.push("`run_terminal`: queue a noninteractive PowerShell process after explicit approval; prefer dedicated IDE tools for builds/tests. `terminal_status`: poll its bounded output and exit code. Queued/running is not completion; zero shell exit is not proof the requested task succeeded. Commands are not OS-sandboxed.");
	if (has("build_codebase_context")) facts.push("`build_codebase_context`: bounded folder/file/symbol outline and selected source excerpts for broad tasks. State omissions; character budget is not exact tokens. Read the target file before editing.");
	if (has("search_codebase")) facts.push("`search_codebase`: local symbol/BM25 search of live loaded source, including unsaved buffers. Cite returned path and line ranges; disclose coverage notices. Read the target file before editing.");
	if (has("get_editor_context")) facts.push("`get_editor_context`: active file, selection, open documents.");
	if (has("query_solution")) facts.push("`query_solution`: inspect workspace structure. Set tasks=true to discover VS Code task selectors for the selected root and active language.");
	if (has("add_project_file")) facts.push("`add_project_file`: request creation of a new project item.");
	if (has("manage_nuget")) facts.push("`manage_nuget`: inspect or request changes to NuGet packages in supported .NET projects.");
	if (has("rename_project_file")) facts.push("`rename_project_file`: rename a project item with host approval; do not rename it on disk behind the project system.");
	if (has("remove_project_file")) facts.push("`remove_project_file`: remove a project item through the host approval flow; never substitute a permanent disk delete.");
	if (has("get_msbuild_properties")) facts.push(policy === "legacy"
		? "`get_msbuild_properties`: query evaluated project properties."
		: "`get_msbuild_properties`: runs dotnet msbuild after approval. Project evaluation can execute code and is unavailable in read-only turns.");
	if (has("read_output_window")) facts.push("`read_output_window`: read output captured by POMP, not arbitrary VS Code output channels.");
	if (has("manage_tests")) facts.push("`manage_tests`: run a VS Code test task by project selector, or discover/run .NET tests after approval. A task exit is not a test case count; list does not verify changes.");
	if (has("manage_git")) facts.push("`manage_git`: inspect repository state and request approved commit/push operations.");
	if (has("vscode_state")) facts.push("`vscode_state`: read VS Code's commands, open tabs, extensions, one setting, tasks, debug configurations, and the outcome of an earlier run (`view: run`).");
	if (has("run_vscode_command")) facts.push("`run_vscode_command`: run a VS Code command (open a page in Simple Browser with `simpleBrowser.show`, open files, start views) instead of asking the user to do it in the command palette. A `running` status is not success." + (has("vscode_state") ? " Confirm an opened page or view with `vscode_state` `view: tabs`." : ""));
	if (has("vscode_action")) facts.push("`vscode_action`: change a VS Code setting, run or stop any task (including a dev server) or start a named debug configuration after approval.");
	if (has("manage_breakpoints")) facts.push("`manage_breakpoints`: approved breakpoint changes, conditions (when true) and tracepoints.");
	if (has("control_debugger")) facts.push("`control_debugger`: approved debugger commands.");
	if (has("add_bookmark")) facts.push("`add_bookmark`: with approval, add a [POMP] bookmark only if the workspace line has no bookmark. Never change an existing bookmark.");
	if (has("read_error_list")) facts.push("`read_error_list`: current diagnostics.");
	if (has("build_solution")) facts.push("`build_solution`: run a VS Code compile/build task by project selector or build a .NET project. Disk builds do not verify unsaved buffers.");
	const state = ["list_breakpoints", "get_debug_state", "list_bookmarks"].filter(has);
	if (state.length > 0) facts.push(`${state.map(name => `\`${name}\``).join(", ")}: debugger and bookmark state.`);

	if (facts.length > 0) lines.push(`- ${facts.join(" ")}`);
	return lines.join("\n");
}

export const GUIDANCE = guidance();

/** customType of the hidden solution announcement (also the key used to detect what was already announced). */
export const SOLUTION_MESSAGE_TYPE = "pomp-solution";

interface SolutionDetails {
	solutionPath: string | null;
	solutionRoot: string | null;
}

function sameSolution(a: string | null, b: string | null): boolean {
	const key = (value: string | null): string | null => (value === null ? null : value.replace(/\//g, "\\").toLowerCase());
	return key(a) === key(b);
}

/** Newest solution announcement recorded on the current session branch, if any. */
function lastAnnouncement(branch: readonly unknown[]): SolutionDetails | undefined {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i] as { type?: unknown; customType?: unknown; details?: unknown } | undefined;
		if (entry?.type !== "custom_message" || entry.customType !== SOLUTION_MESSAGE_TYPE) continue;
		const details = entry.details as Partial<SolutionDetails> | undefined;
		if (details && (typeof details.solutionPath === "string" || details.solutionPath === null)) {
			return { solutionPath: details.solutionPath, solutionRoot: details.solutionRoot ?? null };
		}
		return undefined; // malformed entry: announce again
	}
	return undefined;
}

export function solutionText(state: SolutionDetails, previous: SolutionDetails | undefined): string {
	const lines = [`VS Code workspace root: ${state.solutionRoot ?? "(none)"}.`];
	if (state.solutionPath && /\.slnx?$/i.test(state.solutionPath)) {
		lines.push(`.NET solution: ${state.solutionPath}. Skill \`vs-project\` covers .NET project files, MSBuild and NuGet.`);
	} else if (state.solutionRoot) {
		lines.push("Folder workspace; no .NET solution selected.");
	}
	if (previous) lines.push("Workspace or solution changed. Earlier paths and query results may be stale.");
	return lines.join(" ");
}

/** What a typed /rules shows: the rule names this conversation uses and file diagnostics, never the instructions. */
export function rulesText(state: VsState | undefined, cwd: string, sessionId?: string): string {
	const selected = scanRules(state?.solutionRoot ?? cwd, undefined, sessionId);
	const lines = selected.enabled.map(({ file, mode }) =>
		`- ${path.parse(file).name} (${mode === "pinned" ? pick("고정", "pinned") : pick("자동", "auto")})`);
	const head = lines.length > 0 ? pick("켜진 규칙 {0}개:", "Enabled rules ({0}):", lines.length) : pick("켜진 규칙이 없어요.", "No rules enabled.");
	return [head, ...lines, ...selected.diagnostics.map(diagnostic => `! ${diagnostic}`)].join("\n");
}

export default function pompContext(pi: ExtensionAPI): void {
	if (!isPompHost()) return;
	// Old conversations can still contain rule announcements. Never replay them as user messages.
	pi.on("context", event => {
		if (!event.messages.some(m => m.role === "custom" && m.customType === "pomp-rules")) return;
		return { messages: event.messages.filter(m => m.role !== "custom" || m.customType !== "pomp-rules") };
	});

	pi.on("before_agent_start", (event, ctx) => {
		const previous = event.systemPrompt;
		const systemPrompt = previous.filter(part => typeof part !== "string" || !part.startsWith(RULE_MARKER));
		const cleared = systemPrompt.length !== previous.length ? { systemPrompt } : undefined;
		if (ctx.agent?.kind === "sub") return cleared;
		try {
			const result: {
				systemPrompt?: string[];
				message?: { customType: string; content: string; display: boolean; details: unknown; attribution: "agent" };
			} = {};

			const section = guidance(diskEditPolicy(), callableHostTools(pi));
			const index = systemPrompt.findIndex(part => typeof part === "string" && part.startsWith(GUIDANCE_MARKER));
			if (index < 0) systemPrompt.push(section);
			else if (systemPrompt[index] !== section) systemPrompt[index] = section;

			const state = readVsState();
			const solutionRoot = state?.solutionRoot ?? process.env.POMP_SOLUTION_ROOT ?? null;
			const rules = loadRules(solutionRoot ?? ctx.cwd, undefined, ctx.sessionManager.getSessionId?.());
			for (const diagnostic of rules.diagnostics) pi.logger?.warn?.("pomp-rules", { diagnostic });
			if (rules.text) {
				// role-memory normally appends knowledge after this hook. Also handle reversed hook order.
				const knowledge = systemPrompt.findIndex(part => typeof part === "string" && part.startsWith("<pomp_knowledge>"));
				systemPrompt.splice(knowledge < 0 ? systemPrompt.length : knowledge, 0, rules.text);
			}
			if (systemPrompt.length !== previous.length || systemPrompt.some((part, i) => part !== previous[i])) result.systemPrompt = systemPrompt;
			const branch = ctx.sessionManager.getBranch();
			const prev = lastAnnouncement(branch);
			const location = { solutionRoot, solutionPath: state?.solutionPath ?? null };
			const changed = !prev || !sameSolution(prev.solutionRoot, solutionRoot) ||
				(!!state && !sameSolution(prev.solutionPath, location.solutionPath));
			if (changed && (solutionRoot || location.solutionPath || (state && prev))) {
				result.message = {
					customType: SOLUTION_MESSAGE_TYPE,
					content: solutionText(location, prev),
					display: false,
					details: location,
					attribution: "agent",
				};
			}
			return result.systemPrompt || result.message ? result : undefined;
		} catch (error) {
			try {
				pi.logger?.warn?.("pomp-context: before_agent_start failed", { error: String(error) });
			} catch {
				// ignore
			}
			return cleared;
		}
	});

	pi.registerCommand("pomp-rules", {
		description: "Show current project and user rules and their diagnostics",
		handler: async (args, ctx) => { if (acceptsNoArguments("rules", args, ctx)) ctx.ui.notify(rulesText(readVsState(), ctx.cwd, ctx.sessionManager?.getSessionId?.()), "info"); },
	});

	// VS Code maps /vs-status to pomp-context. Registering the plain name shadows the translated palette entry.
	const names = ["pomp-context", "pomp-status"];
	if (!isVsCodeHost()) names.push("vs-status");
	for (const name of names) pi.registerCommand(name, {
		description: "Show VS Code workspace, solution, unsaved files and callable tools",
		handler: async (args, ctx) => {
			if (!acceptsNoArguments(name === "pomp-context" ? "vs-status" : name, args, ctx)) return;
			const state = readVsState();
			const root = state?.solutionRoot ?? process.env.POMP_SOLUTION_ROOT ?? ctx.cwd;
			const dirty = buildDirtyIndex(state, ctx.cwd).docs.length;
			const open = state?.openDocuments.length ?? 0;
			const offered = offeredHostTools().size;
			const callable = callableHostTools(pi).size;
			ctx.ui.notify(
				state
					? pick(
							"VS Code 작업 영역 {0}, 솔루션 {1}, 열린 문서 {2}개, 저장 안 한 파일 {3}개, 사용 가능한 도구 {4}/{5}개",
							"VS Code workspace {0}, solution {1}, {2} open documents, {3} unsaved files, {4} of {5} host tools callable",
							root, state.solutionPath ?? pick("없음", "none"), open, dirty, callable, offered,
						)
					: pick("VS Code 작업 영역 {0}: 편집기 상태를 읽지 못했어요.", "VS Code workspace {0}: editor state unavailable.", root),
				state ? "info" : "warning",
			);
		},
	});
}
