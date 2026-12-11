// The Alfred side panel: the transcript, the composer and the header menu, all drawn from `alfred.conversation.watch`.
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { ConversationTranscript, type TranscriptView } from "@earendil-works/pi-durable";
import { ItemView, Keymap, Menu, Notice, Platform, setIcon, type Events, type MenuItem, type WorkspaceLeaf } from "obsidian";
import type OnyxPlugin from "../main.ts";
import { ConfirmDelete, label, ModelPicker } from "./dialogs.ts";
import { project, type ChatSource, type ChatState, type ChatTurn } from "./project.ts";
import { KeyedList, turnRow } from "./turn.ts";

export const VIEW_TYPE = "onyx-alfred";
/** About 25 redraws a second while text streams. */
const REDRAW_MS = 40;
const MAX_INPUT_HEIGHT = 160;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class AlfredView extends ItemView {
	private scroller!: HTMLElement;
	private barModel!: HTMLElement;
	private earlier!: HTMLButtonElement;
	private empty!: HTMLElement;
	private queueEl!: HTMLElement;
	private notice!: HTMLElement;
	private noticeText!: HTMLElement;
	private retryButton!: HTMLButtonElement;
	private card!: HTMLElement;
	private cardText!: HTMLElement;
	private toLatest!: HTMLButtonElement;
	private input!: HTMLTextAreaElement;
	private button!: HTMLButtonElement;
	private turns!: KeyedList<ChatTurn>;

	private generation = 0;
	private watch?: { stop(): unknown };
	private transcript?: ConversationTranscript;
	private latest?: TranscriptView;
	private state?: ChatState;
	private timer?: number;
	private lastDraw = 0;
	private following = true;
	private sending = false;
	private sendError?: string;
	/** Chat models of the connected providers. Unset until the first check finishes. */
	private available?: readonly Model<Api>[];

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: OnyxPlugin,
	) {
		super(leaf);
	}

	getViewType() {
		return VIEW_TYPE;
	}
	getDisplayText() {
		return "Alfred";
	}
	getIcon() {
		return "bot";
	}

	focusComposer() {
		this.input?.focus();
	}

	async onOpen() {
		const root = this.contentEl;
		root.empty();
		root.addClass("onyx-chat");
		this.addAction("ellipsis", "Alfred menu", (evt) => this.openMenu(evt));

		// A phone drawer hides the view header, and the Alfred menu with it, so the view has its own copy of the menu button (CSS shows it only in a drawer).
		const bar = root.createDiv({ cls: "onyx-chat-bar" });
		this.barModel = bar.createDiv({ cls: "onyx-chat-bar-model" });
		const menuButton = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Alfred menu" } });
		setIcon(menuButton, "ellipsis");
		menuButton.addEventListener("click", (evt) => this.openMenu(evt));

		this.scroller = root.createDiv({ cls: "onyx-chat-scroll" });
		this.earlier = this.scroller.createEl("button", { cls: "onyx-chat-earlier", text: "Load earlier messages" });
		const list = this.scroller.createDiv({ cls: "onyx-chat-turns" });
		this.queueEl = this.scroller.createDiv({ cls: "onyx-chat-queue" });
		this.notice = this.scroller.createDiv({ cls: "onyx-chat-notice" });
		setIcon(this.notice.createSpan({ cls: "onyx-chat-notice-icon" }), "alert-circle");
		this.noticeText = this.notice.createSpan({ cls: "onyx-chat-notice-text" });
		this.retryButton = this.notice.createEl("button", { cls: "onyx-chat-retry", text: "Retry" });
		this.empty = this.scroller.createDiv({ cls: "onyx-chat-empty" });
		this.empty.createDiv({ cls: "onyx-chat-empty-title", text: "What's on your mind?" });
		this.empty.createDiv({ cls: "onyx-chat-empty-sub", text: "Your ongoing assistant for this vault." });
		this.card = this.scroller.createDiv({ cls: "onyx-chat-connect" });
		this.cardText = this.card.createDiv({ cls: "onyx-chat-connect-text" });
		this.card.createEl("button", { cls: "mod-cta", text: "Connect a Provider" }).addEventListener("click", () => {
			const setting = (this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting;
			setting.open();
			setting.openTabById("onyx");
		});

		const composer = root.createDiv({ cls: "onyx-chat-composer" });
		this.toLatest = composer.createEl("button", { cls: "onyx-chat-to-latest clickable-icon", attr: { "aria-label": "Scroll to latest" } });
		setIcon(this.toLatest, "arrow-down");
		this.input = composer.createEl("textarea", { cls: "onyx-chat-input", attr: { placeholder: "Ask anything", rows: "1" } });
		this.button = composer.createEl("button", { cls: "onyx-chat-send" });

		this.turns = new KeyedList<ChatTurn>(list, turnRow(this.app, this));
		this.register(() => this.turns.dispose());

		this.registerDomEvent(this.scroller, "scroll", () => {
			this.following = this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight < 48;
			this.toLatest.toggle(!this.following);
		});
		this.registerDomEvent(this.scroller, "click", (evt) => {
			const link = (evt.target as HTMLElement).closest?.("a.internal-link");
			const href = link?.getAttribute("data-href") ?? link?.getAttribute("href");
			if (!href) return;
			evt.preventDefault();
			evt.stopPropagation();
			void this.app.workspace.openLinkText(href, "", Keymap.isModEvent(evt));
		});
		this.toLatest.addEventListener("click", () => {
			this.following = true;
			this.scrollToBottom();
		});
		this.earlier.addEventListener("click", () => void this.loadEarlier());
		this.retryButton.addEventListener("click", () => void this.retry());
		this.input.addEventListener("input", () => {
			this.growInput();
			this.paint();
		});
		// On a phone Enter adds a newline and the Send button sends. Ctrl or Cmd+Enter still sends, for a hardware keyboard.
		this.input.addEventListener("keydown", (evt) => {
			if (evt.key !== "Enter" || evt.isComposing) return;
			if (Platform.isMobile ? !(evt.ctrlKey || evt.metaKey) : evt.shiftKey) return;
			evt.preventDefault();
			void this.submit();
		});
		this.button.addEventListener("click", () => void (this.state?.busy && !this.input.value.trim() ? this.stop() : this.submit()));

		this.register(this.plugin.alfred.onReopen(() => void this.attach()));
		this.registerEvent((this.app.workspace as unknown as Events).on("onyx:providers-changed", () => void this.refreshModels()));
		// The on-screen keyboard resizes the view. Stay on the newest message while it does.
		const resize = new ResizeObserver(() => this.following && this.scrollToBottom());
		resize.observe(this.scroller);
		this.register(() => resize.disconnect());
		this.toLatest.toggle(false);
		this.paint();
		await Promise.all([this.attach(), this.refreshModels()]);
	}

	async onClose() {
		this.generation++;
		window.clearTimeout(this.timer);
		await this.watch?.stop();
	}

	// ----- the watch

	/** Starts watching the conversation. Also runs after "Delete Chat…" made a new one. */
	private async attach() {
		const mine = ++this.generation;
		await this.watch?.stop();
		const conversation = this.plugin.alfred.conversation;
		const transcript = new ConversationTranscript((query, limit, c) => conversation.entries(query, limit, undefined, c));
		const watch = await conversation.watch(ctx);
		if (mine !== this.generation) return void watch.stop();
		this.transcript = transcript;
		this.watch = watch;
		this.sendError = undefined;
		this.following = true;
		this.latest = transcript.merge(watch.value);
		this.draw();
		watch.start(async (call) => {
			if (call.kind !== "value" || mine !== this.generation) return;
			this.latest = transcript.merge(call.value);
			this.schedule();
		});
	}

	private schedule() {
		if (this.timer !== undefined) return;
		this.timer = window.setTimeout(
			() => {
				this.timer = undefined;
				this.draw();
			},
			Math.max(0, REDRAW_MS - (performance.now() - this.lastDraw)),
		);
	}

	private async loadEarlier() {
		const t = this.transcript;
		if (!t) return;
		const wasFollowing = this.following;
		const gap = this.latest?.items.find((i) => i.kind === "gap");
		this.latest = gap && gap.kind === "gap" ? await t.fillGap(gap, ctx) : await t.loadEarlier(ctx);
		this.following = wasFollowing;
		this.draw();
	}

	private async refreshModels() {
		try {
			this.available = await this.plugin.models.getAvailable();
		} catch (error) {
			console.error("[onyx] could not check the providers", error);
			this.available = [];
		}
		this.paint();
	}

	// ----- drawing

	private draw() {
		if (!this.latest) return;
		this.lastDraw = performance.now();
		const state = (this.state = project(this.latest as unknown as ChatSource));
		this.turns.sync(state.turns, (t) => t.id);
		const items = this.latest.items;
		this.earlier.toggle(items.some((i) => i.kind === "earlier" || i.kind === "gap"));
		this.queueEl.empty();
		for (const q of state.queued) {
			const bubble = this.queueEl.createDiv({ cls: "onyx-chat-queued" });
			bubble.createDiv({ cls: "onyx-chat-queued-label", text: "Queued" });
			bubble.createDiv({ cls: "onyx-chat-queued-text", text: q.text });
		}
		this.paint();
		if (this.following) this.scrollToBottom();
	}

	/** Everything that depends on the chat state, the provider check or the draft. */
	private paint() {
		const state = this.state;
		const busy = !!state?.busy;
		const connected = this.chatConnected();
		const problem = this.sendError ?? (state?.retrying ? `Retrying after an error: ${state.retrying}` : state?.failure?.text);
		this.notice.toggle(!!problem);
		this.noticeText.setText(problem ?? "");
		this.retryButton.toggle(!!state?.failure && !this.sendError);
		this.empty.toggle(!!state && !state.turns.length && !state.queued.length && !busy);
		this.card.toggle(connected === false);
		if (connected === false) this.cardText.setText(this.connectText());

		const model = this.currentModel();
		this.barModel.setText(model ? `${label(model)} · ${this.providerName(model.provider)}` : (state?.model?.modelId ?? "Alfred"));

		const draft = this.input.value.trim();
		const stop = busy && !draft;
		setIcon(this.button, stop ? "square" : "arrow-up");
		this.button.setAttr("aria-label", stop ? "Stop response" : busy ? "Queue message" : "Send message");
		this.button.toggleClass("is-stop", stop);
		this.button.disabled = !stop && (!draft || connected === false);
		// A notice or card that appears below the messages must not sit out of sight.
		if (this.following) this.scrollToBottom();
	}

	private scrollToBottom() {
		this.scroller.scrollTop = this.scroller.scrollHeight;
		this.toLatest.toggle(false);
	}

	private growInput() {
		this.input.style.height = "auto";
		this.input.style.height = `${Math.min(this.input.scrollHeight, MAX_INPUT_HEIGHT)}px`;
	}

	// ----- provider state

	private providerName(id: string) {
		return this.plugin.models.getProvider(id)?.name ?? id;
	}

	/** `undefined` until the first check ends. False when the chat has no connected provider to answer with. */
	private chatConnected(): boolean | undefined {
		if (!this.available) return undefined;
		const model = this.state?.model;
		if (!this.available.length) return false;
		return model ? this.available.some((m) => m.provider === model.provider) : true;
	}

	private connectText() {
		const model = this.state?.model;
		return this.available?.length && model ? `Connect ${this.providerName(model.provider)} or choose another model.` : "Connect a provider to start chatting with Alfred.";
	}

	private currentModel(): Model<Api> | undefined {
		const ref = this.state?.model;
		return ref ? this.plugin.models.getModel(ref.provider, ref.modelId) : undefined;
	}

	// ----- actions

	private async submit() {
		const text = this.input.value.trim();
		if (!text || this.sending || this.chatConnected() === false) return;
		this.sending = true;
		this.sendError = undefined;
		this.following = true;
		try {
			await this.plugin.alfred.send(text);
			// A rejected send keeps the draft; an accepted one clears it unless the user already typed more.
			if (this.input.value.trim() === text) this.input.value = "";
			this.growInput();
		} catch (error) {
			this.sendError = `Could not send the message: ${errorText(error)}`;
		} finally {
			this.sending = false;
			this.paint();
		}
	}

	private async stop() {
		try {
			await this.plugin.alfred.stop();
		} catch (error) {
			this.sendError = `Could not stop the response: ${errorText(error)}`;
			this.paint();
		}
	}

	private async retry() {
		this.following = true;
		try {
			await this.plugin.alfred.retry();
		} catch (error) {
			this.sendError = `Could not retry: ${errorText(error)}`;
			this.paint();
		}
	}

	private async chooseModel(model: Model<Api>) {
		const effort = this.state?.effort as ModelThinkingLevel | undefined;
		try {
			await this.plugin.alfred.setModel({ provider: model.provider, modelId: model.id }, effort ? clampThinkingLevel(model, effort) : undefined);
		} catch (error) {
			new Notice(`Could not switch models: ${errorText(error)}`);
		}
	}

	private async chooseEffort(level: ModelThinkingLevel) {
		const ref = this.state?.model;
		if (!ref) return;
		try {
			await this.plugin.alfred.setModel(ref, level);
		} catch (error) {
			new Notice(`Could not change the effort: ${errorText(error)}`);
		}
	}

	private async useForNewChats() {
		const ref = this.state?.model;
		if (!ref) return;
		this.plugin.settings.defaultModel = { provider: ref.provider, modelId: ref.modelId };
		this.plugin.settings.defaultEffort = this.state?.effort as ModelThinkingLevel | undefined;
		await this.plugin.saveSettings();
	}

	private openMenu(evt: MouseEvent) {
		const state = this.state;
		const busy = !!state?.busy;
		const model = this.currentModel();
		const effort = (state?.effort ?? "off") as ModelThinkingLevel;
		const menu = new Menu();

		menu.addItem((item) =>
			item
				.setTitle(`Model: ${model ? `${label(model)} · ${this.providerName(model.provider)}` : (state?.model?.modelId ?? "Not chosen")}`)
				.setIcon("cpu")
				.setDisabled(busy || !this.available?.length)
				.onClick(() => new ModelPicker(this.app, this.available ?? [], (id) => this.providerName(id), state?.model, (m) => void this.chooseModel(m)).open()),
		);

		const levels = model ? getSupportedThinkingLevels(model) : [];
		menu.addItem((item) => {
			item.setTitle(`Effort: ${cap(effort)}`).setIcon("brain").setDisabled(busy || levels.length < 2);
			if (busy || levels.length < 2) return;
			const sub = (item as MenuItem & { setSubmenu(): Menu }).setSubmenu();
			for (const level of levels) sub.addItem((i) => i.setTitle(cap(level)).setChecked(level === effort).onClick(() => void this.chooseEffort(level)));
		});

		const def = this.plugin.settings;
		const isDefault = !!state?.model && def.defaultModel?.provider === state.model.provider && def.defaultModel.modelId === state.model.modelId && (def.defaultEffort ?? "off") === effort;
		menu.addItem((item) =>
			item
				.setTitle(`Use ${model ? label(model) : "this model"} for new chats`)
				.setIcon("pin")
				.setDisabled(!state?.model || isDefault)
				.onClick(() => void this.useForNewChats()),
		);

		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle("Delete Chat…")
				.setIcon("trash-2")
				.setWarning(true)
				.onClick(() =>
					new ConfirmDelete(this.app, () => {
						this.plugin.alfred.deleteHistory().catch((error) => new Notice(`Could not delete the chat: ${errorText(error)}`));
					}).open(),
				),
		);
		menu.showAtMouseEvent(evt);
	}
}
