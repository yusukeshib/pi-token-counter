/**
 * Per-Tool Token Usage
 *
 * Appends the number of tokens each tool's OUTPUT contributes to the context
 * to its tool-use row (read / bash / edit / write / grep / find / ls).
 *
 * This is the tool's own cost (its result content), not the cumulative total.
 * The number is colored by size:
 *
 *   blue   (accent)  : small output   (< WARN_TOK)
 *   yellow (warning) : medium output  (< DANGER_TOK)
 *   red    (error)   : large output   (>= DANGER_TOK)
 *
 * How it works:
 *  - The `tool_result` event carries the result content, so we estimate its
 *    tokens there and cache it by toolCallId.
 *  - Only renderCall is overridden; renderResult is omitted so the built-in
 *    result rendering (diffs, syntax highlighting, etc.) is preserved. When the
 *    result arrives the row re-renders and renderCall reads the cached value.
 *
 * Token estimate uses the same heuristic as the built-in estimator (chars / 4).
 */

import type { ExtensionAPI, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
	createBashTool,
	createEditTool,
	createFindTool,
	createGrepTool,
	createLsTool,
	createReadTool,
	createWriteTool,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

// --- Thresholds (tokens of a single tool's output) ---
const WARN_TOK = 1000; // at or above this -> yellow
const DANGER_TOK = 5000; // at or above this -> red

// --- Estimated output tokens per tool call (keyed by toolCallId) ---
const toolTokens = new Map<string, number>();

function tokenColor(tokens: number): ThemeColor {
	if (tokens >= DANGER_TOK) return "error";
	if (tokens >= WARN_TOK) return "warning";
	return "accent";
}

function fmt(n: number): string {
	return n.toLocaleString("en-US");
}

/** Same heuristic as the built-in estimateTokens: text chars / 4. */
function estimateContentTokens(content: unknown): number {
	if (!Array.isArray(content)) return 0;
	let chars = 0;
	for (const block of content) {
		const b = block as { type?: string; text?: unknown } | null;
		if (b && typeof b === "object" && b.type === "text") {
			chars += String(b.text ?? "").length;
		}
	}
	return Math.ceil(chars / 4);
}

/** Append the tool's own token contribution, colored by size. */
function decorate(theme: Theme, title: string, toolCallId: string): string {
	const tokens = toolTokens.get(toolCallId);
	if (tokens === undefined) return title;
	const color = tokenColor(tokens);
	return `${title}${theme.fg(color, `  +${fmt(tokens)} tok`)}`;
}

function clamp(s: string, max: number): string {
	if (s.length <= max) return s;
	return `${s.slice(0, Math.max(0, max - 1))}…`;
}

export default function (pi: ExtensionAPI) {
	const cwd = process.cwd();

	// Estimate each tool's output tokens when its result is finalized.
	pi.on("tool_result", (event) => {
		const e = event as { toolCallId: string; content: unknown };
		toolTokens.set(e.toolCallId, estimateContentTokens(e.content));
	});

	// Build the renderCall title for each tool. Args are loosely typed because
	// each tool has a distinct parameter shape and the builders only read a few
	// optional fields.
	// biome-ignore lint/suspicious/noExplicitAny: heterogeneous per-tool args
	const titleFor: Record<string, (args: any, theme: Theme) => string> = {
		read: (a, t) => {
			let s = `${t.bold("read ")}${a.path ?? ""}`;
			const parts: string[] = [];
			if (a.offset) parts.push(`offset=${a.offset}`);
			if (a.limit) parts.push(`limit=${a.limit}`);
			if (parts.length) s += ` (${parts.join(", ")})`;
			return s;
		},
		bash: (a, t) => `${t.bold("$ ")}${clamp(String(a.command ?? ""), 70)}`,
		edit: (a, t) => `${t.bold("edit ")}${a.path ?? ""}`,
		write: (a, t) => {
			const lines = typeof a.content === "string" ? a.content.split("\n").length : 0;
			return `${t.bold("write ")}${a.path ?? ""}${lines ? ` (${lines} lines)` : ""}`;
		},
		grep: (a, t) => {
			let s = `${t.bold("grep ")}${clamp(String(a.pattern ?? ""), 50)}`;
			if (a.path) s += ` ${a.path}`;
			return s;
		},
		find: (a, t) => `${t.bold("find ")}${clamp(String(a.pattern ?? a.path ?? ""), 60)}`,
		ls: (a, t) => `${t.bold("ls ")}${a.path ?? "."}`,
	};

	// The built-in tool factories have heterogeneous signatures/return types, so
	// the map is intentionally loose.
	// biome-ignore lint/suspicious/noExplicitAny: heterogeneous tool factories
	const factories: Record<string, (cwd: string) => any> = {
		read: createReadTool,
		bash: createBashTool,
		edit: createEditTool,
		write: createWriteTool,
		grep: createGrepTool,
		find: createFindTool,
		ls: createLsTool,
	};

	for (const [name, factory] of Object.entries(factories)) {
		const original = factory(cwd);
		const makeTitle = titleFor[name];

		pi.registerTool({
			name,
			label: name,
			description: original.description,
			parameters: original.parameters,

			async execute(toolCallId, params, signal, onUpdate, ctx) {
				return original.execute(toolCallId, params, signal, onUpdate, ctx);
			},

			// Override only renderCall; omit renderResult to inherit built-in rendering.
			renderCall(args, theme, context) {
				const base = makeTitle ? makeTitle(args, theme) : theme.bold(name);
				return new Text(decorate(theme, base, context.toolCallId), 0, 0);
			},
		});
	}
}
