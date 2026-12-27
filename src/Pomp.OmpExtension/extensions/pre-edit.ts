/**
 * pomp pre-edit guard (omp extension module, `tool_call` hook).
 *
 * VS Code denies direct engine writes by default. Guarded writes require a fresh,
 * complete editor snapshot for this workspace, including when applying staged edits.
 * Only legacy hosts honor POMP_PRE_EDIT_MODE (block/warn/off).
 */
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { hostUi } from "../lib/host-ui.ts";
import { acceptsNoArguments } from "../lib/status-command.ts";
import { mutationTargets } from "../lib/tool-targets.ts";
import { isolatedCopy } from "./permissions.ts";
import {
	buildDirtyIndex,
	callableHostTools,
	diskEditPolicy,
	guardedState,
	isPompHost,
	matchDirtyFiles,
	matchDirtyScopes,
	offeredHostTools,
	pick,
	preEditMode,
	readVsState,
	toAbsolute,
} from "../lib/vs-state.ts";

const MAX_LISTED = 8;

function listFiles(files: readonly string[]): string {
	const shown = files.slice(0, MAX_LISTED).map(file => `  - ${file}`);
	if (files.length > MAX_LISTED) shown.push(`  - ... and ${files.length - MAX_LISTED} more`);
	return shown.join("\n");
}

function blocked(tool: string, reason: string, tools: ReadonlySet<string>) {
	const remedy = tools.has("read_buffer") && tools.has("edit_buffer_hashline")
		? "Use `read_buffer`, then `edit_buffer_hashline`, to edit the live buffer without saving it."
		: "No approved buffer-edit path is available in this conversation. Explain the restriction to the user.";
	return { block: true, reason: `pomp: \`${tool}\` blocked. ${reason} ${remedy} Do not bypass the guard with shell commands.` };
}

export function blockReason(
	toolName: string,
	files: readonly string[],
	tools: ReadonlySet<string> = offeredHostTools(),
): string {
	const reason = `A disk edit could overwrite unsaved editor changes:\n${listFiles(files)}\n` +
		(toolName === "ast_edit" ? "Narrow `paths` to clean files or ask the user to save first." : "Ask the user to save before retrying a disk edit.");
	return blocked(toolName, reason, tools).reason;
}

/** Passive warning used in `warn` mode. */
export function warnText(
	toolName: string,
	files: readonly string[],
	tools: ReadonlySet<string> = offeredHostTools(),
): string {
	const next = tools.has("read_buffer")
		? "Re-read via `read_buffer` before further edits and tell the user a reload prompt may appear."
		: "Tell the user a reload prompt may appear and ask them to save or reload the file before further edits.";
	return (
		`pomp warning: \`${toolName}\` changed on-disk files that have unsaved changes in the editor:\n${listFiles(files)}\n` +
		`The editor buffer and disk now differ. ${next}`
	);
}

/** The working copy of an isolated team or a native worker: no editor shows its files, and POMP reviews its changes as a patch. */
function inOwnCopy(ctx: ExtensionContext, { files, scopes }: { files: readonly string[]; scopes: readonly string[] }): boolean {
	const { POMP_NATIVE_WORKER: worker, POMP_NATIVE_POLICY_ROOT: workspace, POMP_WORKTREE_BASE: base } = process.env;
	const copy = worker === "1" ? !!workspace && path.relative(workspace, ctx.cwd) !== "" : isolatedCopy(ctx.cwd, base, ctx.agent?.kind);
	return copy && [...files, ...scopes].every(target => {
		const full = toAbsolute(target, ctx.cwd);
		if (!full) return false;
		const relative = path.relative(ctx.cwd, full);
		return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..";
	});
}

export default function preEdit(pi: ExtensionAPI): void {
	if (!isPompHost()) return;

	pi.on("session_start", (_event, ctx) => { hostUi(ctx); });
	pi.on("session_switch", (_event, ctx) => { hostUi(ctx); });

	pi.on("tool_call", async (event, ctx) => {
		try {
			const policy = diskEditPolicy();
			const mode = policy === "legacy" ? preEditMode() : "block";
			if (mode === "off") return;
			const targets = mutationTargets(event.toolName, event.input);
			if (!targets || inOwnCopy(ctx, targets)) return;
			if (policy === "deny") {
				return blocked(event.toolName, "Direct disk edits are disabled in VS Code settings.", callableHostTools(pi));
			}
			const unknown = !targets.files.length && !targets.scopes.length;
			if (unknown && policy === "legacy") return;
			if (policy === "guarded") {
				if (await hostUi(ctx).confirm("pomp-refresh-editor-state", event.toolName, { timeout: 5_000 }) !== true) {
					return blocked(event.toolName, "VS Code could not refresh the editor state.", callableHostTools(pi));
				}
			}
			const state = policy === "guarded" ? guardedState() : readVsState();
			if (typeof state === "string") return blocked(event.toolName, state, callableHostTools(pi));
			if (!state) {
				if (process.env.POMP_NATIVE_WORKER === "1") return blocked(event.toolName, "Cannot check for unsaved editor changes.", callableHostTools(pi));
				return;
			}
			const cwd = ctx.cwd;
			const index = buildDirtyIndex(state, cwd);
			if (!index.docs.length) return;
			// `resolve` has no authoritative paths in its input; LSP may also rewrite references
			// outside the named file. Without a complete bound, every dirty buffer is at risk.
			const unbounded = policy === "guarded" && (unknown || event.toolName === "lsp" ||
				targets.files.some(file => !toAbsolute(file, cwd)) || targets.scopes.some(scope => !toAbsolute(scope, cwd)));
			const hits = unbounded ? index.docs.map(doc => doc.display) : [
				...matchDirtyFiles(index, targets.files, cwd),
				...matchDirtyScopes(index, targets.scopes, cwd),
			];
			if (hits.length === 0) return;
			try {
				pi.logger?.debug?.("pomp pre-edit: unsaved editor changes", { tool: event.toolName, mode, files: hits });
			} catch {
				// logging must never affect the decision
			}
			const tools = callableHostTools(pi);
			return mode === "block"
				? { block: true, reason: blockReason(event.toolName, hits, tools) }
				: { additionalContext: warnText(event.toolName, hits, tools) };
		} catch (error) {
			if (diskEditPolicy() !== "legacy") {
				return blocked(event.toolName, "VS Code could not verify the disk edit targets.", callableHostTools(pi));
			}
			try {
				pi.logger?.warn?.("pomp pre-edit: check failed, allowing tool call", { error: String(error) });
			} catch {
				// ignore
			}
			return undefined;
		}
	});

	pi.registerCommand("pomp-guard", {
		description: "Show the disk edit policy and files with unsaved editor changes",
		handler: async (args, ctx) => {
			if (!acceptsNoArguments("guard", args, ctx)) return;
			const policy = diskEditPolicy();
			const state = policy === "guarded" ? guardedState() : readVsState();
			if (typeof state === "string") {
				ctx.ui.notify(`guarded: ${state}`, "warning");
				return;
			}
			const dirty = buildDirtyIndex(state, ctx.cwd).docs.map(doc => doc.display);
			const mode = policy === "legacy" ? preEditMode() : policy;
			const modeText = {
				block: pick("차단", "block"), warn: pick("경고", "warn"), off: pick("꺼짐", "off"),
				deny: pick("디스크 편집 금지", "deny"), guarded: pick("보호 모드", "guarded"),
			}[mode];
			const open = state?.openDocuments.length ?? 0;
			ctx.ui.notify(
				(state
					? pick("저장 안 한 변경 가드: {0}, 열린 문서 {1}개, 저장 안 한 파일 {2}개", "Unsaved-changes guard: {0}, {1} open documents, {2} unsaved files", modeText, open, dirty.length)
					: pick("저장 안 한 변경 가드: {0}, 편집기 상태를 읽지 못했어요.", "Unsaved-changes guard: {0}, the editor state could not be read.", modeText)) + (dirty.length > 0 ? `\n${listFiles(dirty)}` : ""),
				"info",
			);
		},
	});
}
