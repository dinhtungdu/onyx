// The engine's contract with the chat view, settings and vault tools: one durable conversation per vault.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models, ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
	createRegistry,
	Harness,
	LiveDoc,
	type Conversation,
	type Extension,
	type HarnessOptions,
	type ModelRef,
	type Registry,
	type Submission,
} from "@earendil-works/pi-durable";
import { IndexedDbStorage } from "@earendil-works/pi-durable/storage/indexeddb";
import type { UserContent } from "../chat/message.ts";

const ctx = BACKGROUND_CONTEXT;

/** Adapted from Markup's chat, without its capture sentence. */
export const ONYX_INSTRUCTIONS =
	"You are Onyx, the user's ongoing assistant for this vault. This is one continuous conversation, not a chat tied to a note or date. Use relevant vault skills, read existing notes for context, and organize or update the appropriate notes. Do not default to a daily note. Ask when intent is unclear. Use earlier conversation context and the user's corrections and preferences to improve future responses. A message may end with [Open note: path], the note the user has open. It is only a path: read the note with the read tool when the request is about it. Attachments arrive in the message, labeled [Attached image: name], [Attached text file: name] or [Extracted PDF text: name].";

/** The chosen model cannot read images. Thrown before anything is sent. */
export class ImageNotSupportedError extends Error {
	constructor(modelName: string) {
		super(`${modelName} does not support images. Choose a model with image support.`);
	}
}

export interface OnyxChatOptions {
	/**
	 * The IndexedDB database name. Every vault on a desktop shares one IndexedDB origin, so it must be unique per vault.
	 * IndexedDB is the app's own data, outside the vault, so cloud sync never copies it.
	 */
	databaseName: string;
	/** The plugin's one `Models`. */
	models: Models;
	/** What a new chat starts with. Read on demand, so a settings change applies to the next new chat. */
	defaults: () => { model?: ModelRef; effort?: ModelThinkingLevel };
	/** Tools and prompt sections Onyx starts with. Tests install more with `registry.install`. */
	extensions?: readonly Extension[];
	onReport?: HarnessOptions["onReport"];
}

// A plugin that is disabled and enabled again opens the same database before the old harness finished closing.
const closing: Map<string, Promise<void>> = ((globalThis as any)[Symbol.for("onyx.closing")] ??= new Map());

export class OnyxChat {
	/** Extensions Onyx runs with. Starts with `options.extensions`; tests install more. */
	readonly registry: Registry;
	private harness!: Harness;
	private conv!: Conversation;
	private readonly listeners = new Set<() => void>();

	private constructor(private readonly options: OnyxChatOptions) {
		this.registry = createRegistry();
		for (const extension of options.extensions ?? []) this.registry.install(extension);
	}

	static async open(options: OnyxChatOptions): Promise<OnyxChat> {
		const chat = new OnyxChat(options);
		await chat.openHarness();
		return chat;
	}

	/** The root conversation. Replaced by `deleteHistory()`; watch `onReopen` and read this again. */
	get conversation(): Conversation {
		return this.conv;
	}

	/** Called after `deleteHistory()` made a fresh conversation. Returns an unsubscribe function. */
	onReopen(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Queues behind a running answer (follow-up) and starts one when idle. Resolves once admitted, not answered. */
	async send(content: string | UserContent): Promise<Submission> {
		await this.ensureModel();
		if (typeof content !== "string" && content.some((b) => b.type === "image")) {
			const ref = (await this.conv.agent(ctx)).model;
			const model = ref && this.options.models.getModel(ref.provider, ref.modelId);
			if (model && !model.input.includes("image")) throw new ImageNotSupportedError(model.name);
		}
		return this.conv.submit({ type: "input", content, whenBusy: "followUp" }, ctx);
	}

	/** Stops the running answer and withdraws queued messages. The partial answer stays, marked aborted. */
	async stop(): Promise<void> {
		await this.conv.abort(ctx);
	}

	/** Continues after a failed or stopped run, with no new message. Does nothing when there is no failure to retry. */
	async retry(): Promise<Submission | undefined> {
		const live = await this.harness.snapshot(LiveDoc, this.conv.id, ctx);
		if (live?.run !== undefined || live?.runFailure === undefined) return undefined;
		await this.ensureModel();
		return this.conv.submit({ type: "continue" }, ctx);
	}

	/** Applies from the next request. `effort` unset keeps the conversation's current level. */
	async setModel(model: ModelRef, effort?: ModelThinkingLevel): Promise<void> {
		await this.conv.configure({ model, ...(effort ? { thinkingLevel: effort } : {}) }, ctx);
	}

	/** Aborts, closes, deletes the database, and starts a fresh conversation. */
	async deleteHistory(): Promise<void> {
		await this.conv.abort(ctx).catch(() => {});
		await this.closeHarness();
		await IndexedDbStorage.delete(this.options.databaseName);
		await this.openHarness();
		for (const listener of this.listeners) listener();
	}

	/** Closes the database. Call from the plugin's `onunload`; a later `open` waits for it. */
	close(): Promise<void> {
		return this.closeHarness();
	}

	private async openHarness(): Promise<void> {
		const { databaseName, models, onReport } = this.options;
		await closing.get(databaseName);
		this.harness = await Harness.open(
			await IndexedDbStorage.open(databaseName),
			{ models, registry: this.registry, onReport, identity: { attribution: { name: "Onyx", url: "https://github.com/dinhtungdu/onyx" } } },
			ctx,
		);
		const first = await this.pickModel();
		this.conv = await this.harness.root(ctx, {
			agent: { ...(first ? { model: first.model } : {}), ...(first?.effort ? { thinkingLevel: first.effort } : {}), instructions: ONYX_INSTRUCTIONS },
		});
		this.harness.resume();
	}

	private closeHarness(): Promise<void> {
		const name = this.options.databaseName;
		const done = this.harness.close(ctx).finally(() => {
			if (closing.get(name) === done) closing.delete(name);
		});
		closing.set(name, done);
		return done;
	}

	/** A chat made before any provider was connected has no model. Give it one when the user sends something. */
	private async ensureModel(): Promise<void> {
		if ((await this.conv.agent(ctx)).model) return;
		const pick = await this.pickModel();
		if (pick) await this.conv.configure({ model: pick.model, ...(pick.effort ? { thinkingLevel: pick.effort } : {}) }, ctx);
	}

	/** The default model from settings, else the first model of a connected provider. */
	private async pickModel(): Promise<{ model: ModelRef; effort?: ModelThinkingLevel } | undefined> {
		const { model, effort } = this.options.defaults();
		if (model) return { model, effort };
		const first = (await this.options.models.getAvailable())[0];
		return first ? { model: { provider: first.provider, modelId: first.id }, effort } : undefined;
	}
}
