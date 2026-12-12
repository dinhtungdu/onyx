// Turns what the conversation watch gives (entries plus the `pi.live`, `pi.inbox` and `pi.agent` docs) into the
// turns the chat view draws. Pure data in, plain objects out, so it is easy to test. Follows Markup's projection.
import { parseUser, type ShownAttachment } from "./message.ts";

/** The parts of a pi-ai message the chat reads. Entries from a watch are JSON, so this is all structural. */
type Block =
	| { type: "text"; text: string }
	| { type: "thinking"; thinking: string; redacted?: boolean }
	| { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }
	| { type: "image"; data: string; mimeType: string };
interface Message {
	role: string;
	content?: string | Block[];
	toolCallId?: string;
	isError?: boolean;
	details?: unknown;
	stopReason?: string;
}
interface Entry {
	id: string | number;
	kind: string;
	model?: Message[];
}
interface Slot {
	callId?: string;
	status: "pending" | "running" | "sleeping" | "waiting" | "done";
	output?: string;
	details?: unknown;
}

/** What the view needs from a `TranscriptView`. */
export interface ChatSource {
	items: readonly ({ kind: "entry"; entry: Entry } | { kind: "gap" } | { kind: "earlier" })[];
	docs: Readonly<Record<string, any>>;
}

export type ToolStatus = "Pending" | "Running" | "Done" | "Failed" | "Interrupted";

export interface ChatTool {
	id: string;
	name: string;
	/** `Skill · name` for a skill load, else the tool name. */
	title: string;
	isSkill: boolean;
	args: unknown;
	output: string;
	/** What the tool reported for the UI (`api.details`), live while it runs and kept on its result. */
	details?: unknown;
	status: ToolStatus;
}

export type WorkItem =
	| { id: string; kind: "commentary" | "thinking"; text: string }
	| { id: string; kind: "tool"; tool: ChatTool };

export interface ChatTurn {
	id: string;
	/** The typed text. Absent when the window starts in the middle of a turn. */
	prompt?: string;
	/** The note that was open when the message was sent. */
	note?: string;
	attachments: ShownAttachment[];
	work: WorkItem[];
	answer: string;
	working: boolean;
}

export interface ChatState {
	turns: ChatTurn[];
	busy: boolean;
	queued: { id: string; text: string }[];
	/** Why the newest run ended without an answer. Only while idle. */
	failure?: { reason: string; text: string };
	/** The model call failed and Onyx is waiting to try again. */
	retrying?: string;
	model?: { provider: string; modelId: string };
	effort?: string;
}

const FAILURE_TEXT: Record<string, string> = {
	aborted: "Response stopped.",
	no_model: "No model is available. Connect a provider or choose a model.",
	interrupted: "The response was interrupted.",
	turn_limit: "Onyx reached the limit of tool rounds for one answer.",
	nothing_to_answer: "There is nothing to answer.",
	restart_limit: "The response kept failing and was stopped.",
};

export function describeFailure(failure: { reason: string; detail?: string }): string {
	if (failure.reason === "model_error") return failure.detail ? `Response failed: ${failure.detail}` : "Response failed.";
	return FAILURE_TEXT[failure.reason] ?? `Response failed (${failure.reason}${failure.detail ? `: ${failure.detail}` : ""}).`;
}

export function messageText(content: string | Block[] | undefined): string {
	if (typeof content === "string") return content;
	return (content ?? []).map((b) => (b.type === "text" ? b.text : b.type === "image" ? "[image]" : "")).join("");
}

/** The name of a skill a `load_skill` call loads, or undefined for any other call. */
function skillName(name: string, args: any): string | undefined {
	return name === "load_skill" && typeof args?.name === "string" ? args.name : undefined;
}

export function toolCounts(work: readonly WorkItem[]) {
	const tools = work.flatMap((w) => (w.kind === "tool" ? [w.tool] : []));
	return {
		tools: tools.filter((t) => !t.isSkill).length,
		skills: tools.filter((t) => t.isSkill).length,
		failed: tools.filter((t) => t.status === "Failed").length,
		interrupted: tools.filter((t) => t.status === "Interrupted").length,
	};
}

/** "Working…" while the turn runs, then "Work · 2 tools · 1 failed". */
export function workTitle(turn: Pick<ChatTurn, "work" | "working">): string {
	if (turn.working) return "Working…";
	const c = toolCounts(turn.work);
	const parts = ["Work"];
	if (c.tools) parts.push(`${c.tools} tool${c.tools === 1 ? "" : "s"}`);
	if (c.skills) parts.push(`${c.skills} skill${c.skills === 1 ? "" : "s"}`);
	if (c.failed) parts.push(`${c.failed} failed`);
	if (c.interrupted) parts.push(`${c.interrupted} interrupted`);
	return parts.join(" · ");
}

export function project(source: ChatSource): ChatState {
	const live = source.docs["pi.live"] ?? {};
	const busy = live.run !== undefined;
	const entries = source.items.flatMap((i) => (i.kind === "entry" ? [i.entry] : []));
	const slots: Slot[] = live.tools ?? [];

	const results = new Map<string, Message>();
	for (const e of entries) {
		const m = e.model?.[0];
		if (e.kind === "pi.tool-result" && m?.toolCallId) results.set(m.toolCallId, m);
	}

	// The streaming partial counts as the newest assistant message, unless it is already the last entry.
	const liveMessage: Message | undefined = live.generation?.message;
	const lastAssistant = [...entries].reverse().find((e) => e.kind === "pi.assistant");

	type Item = { key: string; message: Message };
	let pending: Item[] = [];
	const turns: ChatTurn[] = [];

	/** Calls of the newest assistant message: the ones a running round still owns while they have no result. */
	const newest = liveMessage ?? lastAssistant?.model?.[0];
	const currentCalls = new Set<string>(
		((newest?.content as Block[] | undefined) ?? []).flatMap((b) => (b.type === "toolCall" ? [b.id] : [])),
	);

	function tool(call: Extract<Block, { type: "toolCall" }>): ChatTool {
		const result = results.get(call.id);
		const slot = slots.find((s) => s.callId === call.id);
		let status: ToolStatus;
		if (result) status = result.isError ? "Failed" : "Done";
		else if (busy && slot && slot.status !== "done") status = slot.status === "pending" ? "Pending" : "Running";
		else if (busy && !slot && currentCalls.has(call.id)) status = "Pending";
		else status = "Interrupted"; // no result and nobody running it: never show it as done
		const skill = skillName(call.name, call.arguments);
		return {
			id: call.id,
			name: call.name,
			title: skill ? `Skill · ${skill}` : call.name,
			isSkill: !!skill,
			args: call.arguments,
			output: result ? messageText(result.content) : (slot?.output ?? ""),
			details: result ? result.details : slot?.details,
			status,
		};
	}

	function finish(working: boolean) {
		const turn = turns.at(-1);
		if (!turn) {
			pending = [];
			return;
		}
		turn.working = working;
		pending.forEach(({ key, message }, index) => {
			const blocks = Array.isArray(message.content) ? message.content : [];
			const isAnswer = index === pending.length - 1 && !blocks.some((b) => b.type === "toolCall");
			blocks.forEach((block, i) => {
				const id = `${key}-${i}`;
				if (block.type === "text" && block.text) {
					if (isAnswer) turn.answer += block.text;
					else turn.work.push({ id, kind: "commentary", text: block.text });
				} else if (block.type === "thinking" && block.thinking && !block.redacted) {
					turn.work.push({ id, kind: "thinking", text: block.thinking });
				} else if (block.type === "toolCall") {
					turn.work.push({ id: block.id, kind: "tool", tool: tool(block) });
				}
			});
		});
		pending = [];
	}

	for (const e of entries) {
		const m = e.model?.[0];
		if (e.kind === "pi.user" && m) {
			finish(false);
			const shown = parseUser(m.content as string | Block[]);
			turns.push({ id: String(e.id), prompt: shown.text, note: shown.note, attachments: shown.attachments, work: [], answer: "", working: false });
		} else if (e.kind === "pi.assistant" && m) {
			if (!turns.length) turns.push({ id: `before-${e.id}`, attachments: [], work: [], answer: "", working: false });
			pending.push({ key: String(e.id), message: m });
		}
	}
	if (liveMessage && JSON.stringify(liveMessage.content) !== JSON.stringify(pending.at(-1)?.message.content)) {
		if (!turns.length) turns.push({ id: "live-start", attachments: [], work: [], answer: "", working: false });
		pending.push({ key: "live", message: liveMessage });
	}
	finish(busy);

	const queued = ((source.docs["pi.inbox"]?.items ?? []) as any[])
		.filter((i) => i.mode !== "write")
		.map((i) => {
			const shown = parseUser(i.content);
			const files = shown.attachments.length;
			return { id: String(i.id), text: shown.text || (files ? `${files} attachment${files === 1 ? "" : "s"}` : "") };
		});
	const failure = !busy && live.runFailure ? { reason: live.runFailure.reason as string, text: describeFailure(live.runFailure) } : undefined;
	const agent = source.docs["pi.agent"] ?? {};
	return {
		turns,
		busy,
		queued,
		failure,
		retrying: busy ? live.generation?.retry?.error : undefined,
		model: agent.model,
		effort: agent.thinkingLevel,
	};
}
