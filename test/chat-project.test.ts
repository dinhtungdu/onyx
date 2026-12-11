// How the chat view reads a conversation: tools, work titles and failures.
import { expect, test } from "vitest";
import { project, workTitle, type ChatSource } from "../src/chat/project.ts";

const user = (id: number, text: string) => ({ kind: "entry" as const, entry: { id, kind: "pi.user", model: [{ role: "user", content: text }] } });
const assistant = (id: number, content: any[]) => ({ kind: "entry" as const, entry: { id, kind: "pi.assistant", model: [{ role: "assistant", content }] } });
const result = (id: number, callId: string, text: string, isError = false) => ({
	kind: "entry" as const,
	entry: { id, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: callId, isError, content: [{ type: "text", text }] }] },
});
const call = (id: string, name = "read") => ({ type: "toolCall", id, name, arguments: { path: "a.md", name: "daily" } });

test("a tool call with no result while idle is Interrupted, never Done", () => {
	const source: ChatSource = { items: [user(1, "hi"), assistant(2, [call("c1")])], docs: {} };
	const turn = project(source).turns[0]!;
	expect(turn.work.map((w) => (w.kind === "tool" ? w.tool.status : w.kind))).toEqual(["Interrupted"]);
	expect(workTitle(turn)).toBe("Work · 1 tool · 1 interrupted");
});

test("the last assistant message without tool calls is the answer; the rest is work; failures count in the title", () => {
	const source: ChatSource = {
		items: [user(1, "hi"), assistant(2, [{ type: "text", text: "Looking." }, call("c1"), call("c2", "load_skill")]), result(3, "c1", "boom", true), result(4, "c2", "ok"), assistant(5, [{ type: "text", text: "Done." }])],
		docs: {},
	};
	const state = project(source);
	const turn = state.turns[0]!;
	expect(turn.answer).toBe("Done.");
	expect(turn.working).toBe(false);
	expect(workTitle(turn)).toBe("Work · 1 tool · 1 skill · 1 failed");
	expect(state.failure).toBeUndefined();
});

test("while busy the streamed partial is the live message and an unfinished tool is Running", () => {
	const source: ChatSource = {
		items: [user(1, "hi"), assistant(2, [call("c1")])],
		docs: { "pi.live": { run: {}, tools: [{ callId: "c1", status: "running", output: "partial" }], generation: { message: { role: "assistant", content: [{ type: "text", text: "Streaming" }] } } } },
	};
	const turn = project(source).turns[0]!;
	expect(turn.working).toBe(true);
	expect(turn.answer).toBe("Streaming");
	expect(turn.work[0]).toMatchObject({ kind: "tool", tool: { status: "Running", output: "partial" } });
	expect(workTitle(turn)).toBe("Working…");
});

test("a failed run shows its reason only when idle; queued messages come from the inbox", () => {
	const idle = project({ items: [user(1, "hi")], docs: { "pi.live": { runFailure: { reason: "model_error", detail: "429" } }, "pi.inbox": { items: [{ id: 9, mode: "followUp", content: "later" }] } } });
	expect(idle.failure?.text).toBe("Response failed: 429");
	expect(idle.queued).toEqual([{ id: "9", text: "later" }]);
	const busy = project({ items: [user(1, "hi")], docs: { "pi.live": { run: {}, runFailure: { reason: "aborted" } } } });
	expect(busy.failure).toBeUndefined();
});

test("a user message with a note path, an image and files shows as text, note and attachments, not raw labels", () => {
	const content: any[] = [
		{ type: "text", text: "Add this receipt" },
		{ type: "text", text: "[Open note: Trips/Da Lat.md]" },
		{ type: "text", text: "[Attached image: receipt.jpg]" },
		{ type: "image", data: "QUJD", mimeType: "image/jpeg" },
		{ type: "text", text: "[Attached text file: list.csv]\na,b\n1,2" },
		{ type: "text", text: "[Extracted PDF text: bill.pdf]\nTotal 245,000" },
	];
	const source: ChatSource = { items: [{ kind: "entry", entry: { id: 1, kind: "pi.user", model: [{ role: "user", content }] } }], docs: {} };
	const turn = project(source).turns[0]!;
	expect(turn.prompt).toBe("Add this receipt");
	expect(turn.note).toBe("Trips/Da Lat.md");
	expect(turn.attachments).toEqual([
		{ name: "receipt.jpg", kind: "image", image: { data: "QUJD", mimeType: "image/jpeg" } },
		{ name: "list.csv", kind: "file" },
		{ name: "bill.pdf (text only)", kind: "file" },
	]);
});

test("a typed line that only looks like a label stays text", () => {
	const turn = project({ items: [user(1, "[Open note: x.md]")], docs: {} }).turns[0]!;
	expect(turn.note).toBeUndefined();
	expect(turn.prompt).toBe("[Open note: x.md]");
});
