// The engine on IndexedDB (fake-indexeddb here) with a scripted faux model: the same turns the e2e script runs inside Obsidian.
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { defineExtension, defineTool, UserEntry, AssistantEntry } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ONYX_INSTRUCTIONS, OnyxChat } from "../src/engine/onyx-chat.ts";

const ctx = (await import("@earendil-works/chord/context")).BACKGROUND_CONTEXT;
let name: string;
let n = 0;
let chats: OnyxChat[] = [];

beforeEach(() => {
	name = `onyx-chat-test-${++n}`;
});
afterEach(async () => {
	await Promise.all(chats.map((c) => c.close().catch(() => {})));
	chats = [];
});

function setup(faux: ReturnType<typeof fauxProvider>, connected = true) {
	const models = createModels({ credentials: new InMemoryCredentialStore() });
	models.setProvider(faux.provider);
	const model = { provider: "faux", modelId: faux.getModel().id };
	const open = async (databaseName = name) => {
		const chat = await OnyxChat.open({ databaseName, models, defaults: () => (connected ? { model } : {}) });
		chats.push(chat);
		return chat;
	};
	return { models, model, open };
}

async function entries(chat: OnyxChat) {
	const view = await (await chat.conversation.watch(ctx)).value;
	return view.entries;
}

test("a turn with a tool call is answered and survives closing and reopening the database", async () => {
	const faux = fauxProvider();
	const { open } = setup(faux);
	let seen: string | undefined;
	const chat = await open();
	chat.registry.install(
		defineExtension({
			name: "test",
			tools: [
				defineTool({
					name: "echo",
					description: "Echo text",
					parameters: obj({ text: str() }),
					async execute(args) {
						seen = args.text;
						return { output: [{ type: "text", text: `echoed ${args.text}` }] };
					},
				}),
			],
		}),
	);
	faux.setResponses([fauxAssistantMessage([fauxToolCall("echo", { text: "hi" })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("Done: echoed hi")])]);
	const submission = await chat.send("say hi");
	const settled = await submission.wait(ctx);
	expect(settled.status).toBe("done");
	expect(seen).toBe("hi");

	await chat.close();
	const again = await open();
	const kinds = (await entries(again)).map((e) => e.kind);
	expect(kinds).toContain("pi.tool-result");
	const last = (await entries(again)).at(-1)!;
	expect(AssistantEntry.is(last)).toBe(true);
	expect(JSON.stringify(last)).toContain("Done: echoed hi");
	expect((await again.conversation.agent(ctx)).instructions).toBe(ONYX_INSTRUCTIONS);
});

test("stop keeps the partial answer, marked aborted, and retry continues the run", async () => {
	const faux = fauxProvider({ tokensPerSecond: 8 });
	const { open } = setup(faux);
	const chat = await open();
	faux.setResponses([fauxAssistantMessage([fauxText("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five twenty-six twenty-seven twenty-eight twenty-nine thirty")])]);
	const submission = await chat.send("count");
	await new Promise((r) => setTimeout(r, 1500));
	await chat.stop();
	const settled = await submission.wait(ctx);
	expect(settled).toMatchObject({ status: "unanswered", reason: "aborted" });
	const assistant = (await entries(chat)).filter((e) => AssistantEntry.is(e)).at(-1)!;
	expect(JSON.stringify(assistant)).toContain('"stopReason":"aborted"');
	expect(JSON.stringify(assistant)).toContain("one two");

	faux.setResponses([fauxAssistantMessage([fauxText("finished")])]);
	const retried = await chat.retry();
	expect((await retried!.wait(ctx)).status).toBe("done");
	expect(await chat.retry()).toBeUndefined();
});

test("a message sent while busy is queued and answered after the first", async () => {
	const faux = fauxProvider({ tokensPerSecond: 40 });
	const { open } = setup(faux);
	const chat = await open();
	faux.setResponses([fauxAssistantMessage([fauxText("first answer is a fairly long sentence here")]), fauxAssistantMessage([fauxText("second")])]);
	const first = await chat.send("one");
	const second = await chat.send("two");
	expect((await first.wait(ctx)).status).toBe("done");
	expect((await second.wait(ctx)).status).toBe("done");
	const users = (await entries(chat)).filter((e) => UserEntry.is(e));
	expect(users).toHaveLength(2);
});

test("deleteHistory deletes the database and starts an empty conversation; listeners hear about it", async () => {
	const faux = fauxProvider();
	const { open } = setup(faux);
	const chat = await open();
	faux.setResponses([fauxAssistantMessage([fauxText("hello")])]);
	await (await chat.send("hi")).wait(ctx);
	expect((await entries(chat)).length).toBeGreaterThan(0);
	const before = chat.conversation;
	let reopened = 0;
	chat.onReopen(() => reopened++);
	await chat.deleteHistory();
	expect(reopened).toBe(1);
	expect(chat.conversation).not.toBe(before);
	expect((await entries(chat)).filter((e) => UserEntry.is(e))).toHaveLength(0);
	// The new conversation answers again.
	faux.setResponses([fauxAssistantMessage([fauxText("fresh")])]);
	expect((await (await chat.send("hi again")).wait(ctx)).status).toBe("done");
	expect((await indexedDB.databases()).map((d) => d.name)).toContain(name);
});

test("with no default model it picks one once a provider is connected, and setModel switches", async () => {
	const faux = fauxProvider({ models: [{ id: "a" }, { id: "b" }] });
	const { open, model, models } = setup(faux, false);
	models.deleteProvider("faux"); // nothing connected yet
	const chat = await open();
	expect((await chat.conversation.agent(ctx)).model).toBeUndefined();
	models.setProvider(faux.provider);
	faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
	await (await chat.send("hi")).wait(ctx);
	expect((await chat.conversation.agent(ctx)).model).toEqual({ provider: "faux", modelId: "a" });
	await chat.setModel({ provider: model.provider, modelId: "b" }, "high");
	const agent = await chat.conversation.agent(ctx);
	expect(agent.model?.modelId).toBe("b");
	expect(agent.thinkingLevel).toBe("high");
});

test("two vaults have separate histories, and deleting one leaves the other", async () => {
	const faux = fauxProvider();
	const { open } = setup(faux);
	const a = await open(`${name}-a`);
	const b = await open(`${name}-b`);
	faux.setResponses([fauxAssistantMessage([fauxText("only in a")])]);
	await (await a.send("hello a")).wait(ctx);
	expect((await entries(b)).filter((e) => UserEntry.is(e))).toHaveLength(0);
	await b.deleteHistory();
	expect((await entries(a)).filter((e) => UserEntry.is(e))).toHaveLength(1);
});

test("an image goes to a model that reads images with its labels, and a text-only model refuses before anything is stored", async () => {
	const faux = fauxProvider({ models: [{ id: "sees", name: "Sees" }, { id: "blind", name: "Blind", input: ["text"] }] });
	const { open, model } = setup(faux);
	const chat = await open();
	const content = [
		{ type: "text" as const, text: "what is this?" },
		{ type: "text" as const, text: "[Open note: Trips/Da Lat.md]" },
		{ type: "text" as const, text: "[Attached image: a.jpg]" },
		{ type: "image" as const, data: "QUJD", mimeType: "image/jpeg" },
	];

	await chat.setModel({ provider: model.provider, modelId: "blind" });
	const before = (await entries(chat)).length;
	await expect(chat.send(content)).rejects.toThrow("Blind does not support images. Choose a model with image support.");
	expect((await entries(chat)).length).toBe(before);
	// Text and a note path are fine for it.
	faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
	expect((await (await chat.send(content.filter((b) => b.type === "text"))).wait(ctx)).status).toBe("done");

	await chat.setModel({ provider: model.provider, modelId: "sees" });
	let seen: unknown;
	faux.setResponses([
		(context) => {
			seen = context.messages.filter((m) => m.role === "user").at(-1)?.content;
			return fauxAssistantMessage([fauxText("a picture")]);
		},
	]);
	expect((await (await chat.send(content)).wait(ctx)).status).toBe("done");
	expect(seen).toEqual(content);
});
