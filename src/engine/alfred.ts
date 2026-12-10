// The engine's contract with the chat view, settings and vault tools: one durable Alfred conversation per vault.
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
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";

const ctx = BACKGROUND_CONTEXT;

/** Adapted from Markup's Alfred, without its capture sentence. */
export const ALFRED_INSTRUCTIONS =
	"You are Alfred, the user's ongoing assistant for this vault. This is one continuous conversation, not a chat tied to a note or date. Use relevant vault skills, read existing notes for context, and organize or update the appropriate notes. Do not default to a daily note. Ask when intent is unclear. Use earlier conversation context and the user's corrections and preferences to improve future responses.";

export interface AlfredOptions {
	/** Where the SQLite database lives. Outside the vault, so cloud sync never copies a live database. */
	databasePath: string;
	/** The plugin's one `Models`. */
	models: Models;
	/** What a new chat starts with. Read on demand, so a settings change applies to the next new chat. */
	defaults: () => { model?: ModelRef; effort?: ModelThinkingLevel };
	/** Tools and prompt sections Alfred starts with. Tests install more with `registry.install`. */
	extensions?: readonly Extension[];
	onReport?: HarnessOptions["onReport"];
}

// A plugin that is disabled and enabled again opens the same database before the old harness finished closing.
const closing: Map<string, Promise<void>> = ((globalThis as any)[Symbol.for("onyx.closing")] ??= new Map());

export class AlfredChat {
	/** Extensions Alfred runs with. Starts with `options.extensions`; tests install more. */
	readonly registry: Registry;
	private harness!: Harness;
	private conv!: Conversation;
	private readonly listeners = new Set<() => void>();

	private constructor(private readonly options: AlfredOptions) {
		this.registry = createRegistry();
		for (const extension of options.extensions ?? []) this.registry.install(extension);
	}

	static async open(options: AlfredOptions): Promise<AlfredChat> {
		const chat = new AlfredChat(options);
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
	async send(text: string): Promise<Submission> {
		await this.ensureModel();
		return this.conv.submit({ type: "input", content: text, whenBusy: "followUp" }, ctx);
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

	/** Aborts, closes, deletes the database files, and starts a fresh conversation. */
	async deleteHistory(): Promise<void> {
		const file = this.options.databasePath;
		await this.conv.abort(ctx).catch(() => {});
		await this.closeHarness();
		await Promise.all(["", "-wal", "-shm"].map((suffix) => rm(file + suffix, { force: true })));
		await this.openHarness();
		for (const listener of this.listeners) listener();
	}

	/** Closes the database. Call from the plugin's `onunload`; a later `open` waits for it. */
	close(): Promise<void> {
		return this.closeHarness();
	}

	private async openHarness(): Promise<void> {
		const { databasePath, models, onReport } = this.options;
		await closing.get(databasePath);
		await mkdir(dirname(databasePath), { recursive: true, mode: 0o700 });
		this.harness = await Harness.open(
			await openNodeSqliteStorage(databasePath),
			{ models, registry: this.registry, onReport, identity: { attribution: { name: "Onyx", url: "https://github.com/dinhtungdu/onyx" } } },
			ctx,
		);
		const first = await this.pickModel();
		this.conv = await this.harness.root(ctx, {
			agent: { ...(first ? { model: first.model } : {}), ...(first?.effort ? { thinkingLevel: first.effort } : {}), instructions: ALFRED_INSTRUCTIONS },
		});
		this.harness.resume();
	}

	private closeHarness(): Promise<void> {
		const path = this.options.databasePath;
		const done = this.harness.close(ctx).finally(() => {
			if (closing.get(path) === done) closing.delete(path);
		});
		closing.set(path, done);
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
