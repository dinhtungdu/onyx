// The Onyx side panel: the transcript, the composer and the header menu, all drawn from `chat.conversation.watch`.
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { ConversationTranscript, type TranscriptView } from "@earendil-works/pi-durable";
import { ItemView, Keymap, Menu, Notice, Platform, setIcon, type Events, type MenuItem, type WorkspaceLeaf } from "obsidian";
import type OnyxPlugin from "../main.ts";
import { ImageNotSupportedError } from "../engine/onyx-chat.ts";
import { readAttachment } from "./attachments.ts";
import { ConfirmDelete, label, ModelPicker } from "./dialogs.ts";
import { MAX_ATTACHMENTS, userContent, type Attachment } from "./message.ts";
import { project, type ChatSource, type ChatState, type ChatTurn } from "./project.ts";
import { researchPrompt } from "./research.ts";
import { KeyedList, noteTitle, turnRow } from "./turn.ts";

export const VIEW_TYPE = "onyx-chat";
/** About 25 redraws a second while text streams. */
const REDRAW_MS = 40;
/** The text field grows up to this tall, then scrolls. */
const maxInputHeight = () => (Platform.isMobile ? 180 : 160);

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class OnyxView extends ItemView {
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
	private tray!: HTMLElement;
	private clip!: HTMLButtonElement;
	private researchToggle!: HTMLButtonElement;
	private picker!: HTMLInputElement;
	private turns!: KeyedList<ChatTurn>;
	private drawerWatch?: MutationObserver;

	private generation = 0;
	private closed = false;
	private buttonIcon?: string;
	private watch?: { stop(): unknown };
	private transcript?: ConversationTranscript;
	private latest?: TranscriptView;
	private state?: ChatState;
	private timer?: number;
	private lastDraw = 0;
	private following = true;
	private sending = false;
	private sendError?: string;
	private modelKey?: string;
	/** Files picked or pasted for the next message. */
	private attachments: Attachment[] = [];
	/** Files still being read. */
	private importing = 0;
	/** The Deep research toggle: on, the next message goes out as "Deep research: …". */
	private research = false;
	/** The note that is open, and the one the user dropped from this message. */
	private note?: string;
	private droppedNote?: string;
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
		return "Onyx";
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
		this.addAction("ellipsis", "Onyx menu", (evt) => this.openMenu(evt));

		// A phone drawer hides the view header, and the Onyx menu with it, so the view has its own copy of the menu button (CSS shows it only in a drawer).
		const bar = root.createDiv({ cls: "onyx-chat-bar" });
		this.barModel = bar.createDiv({ cls: "onyx-chat-bar-model" });
		const menuButton = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Onyx menu" } });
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
			setting.openTabById("onyx-agent");
		});

		// One rounded box, as in Markup: the chips on top, then the text, then a row with the paperclip and the one main button.
		const composer = root.createDiv({ cls: "onyx-chat-composer" });
		this.toLatest = composer.createEl("button", { cls: "onyx-chat-to-latest clickable-icon", attr: { "aria-label": "Scroll to latest" } });
		setIcon(this.toLatest, "arrow-down");
		this.tray = composer.createDiv({ cls: "onyx-chat-tray" });
		this.input = composer.createEl("textarea", { cls: "onyx-chat-input", attr: { placeholder: "Ask anything", rows: "1" } });
		this.picker = composer.createEl("input", { cls: "onyx-chat-picker-input", attr: { type: "file", multiple: "", hidden: "" } });
		const row = composer.createDiv({ cls: "onyx-chat-row" });
		this.clip = row.createEl("button", { cls: "onyx-chat-clip", attr: { "aria-label": "Attach files" } });
		setIcon(this.clip, "paperclip");
		this.researchToggle = row.createEl("button", { cls: "onyx-chat-research", attr: { "aria-label": "Deep research", "aria-pressed": "false" } });
		setIcon(this.researchToggle, "telescope");
		this.button = row.createEl("button", { cls: "onyx-chat-send" });

		this.turns = new KeyedList<ChatTurn>(list, turnRow(this.app, this, { stop: () => void this.stop(), open: (path) => void this.app.workspace.openLinkText(path, "", false) }));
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
		this.clip.addEventListener("click", (evt) => this.openPicker(evt));
		this.researchToggle.addEventListener("click", () => {
			this.research = !this.research;
			this.drawTray();
			this.paint();
		});
		this.picker.addEventListener("change", () => {
			const files = Array.from(this.picker.files ?? []);
			this.picker.value = "";
			void this.addFiles(files);
		});
		this.input.addEventListener("paste", (evt) => {
			const files = Array.from(evt.clipboardData?.files ?? []);
			if (!files.length) return;
			evt.preventDefault();
			void this.addFiles(files, true);
		});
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
		this.button.addEventListener("click", () => void (this.state?.busy && !this.input.value.trim() && !this.attachments.length ? this.stop() : this.submit()));

		for (const name of ["file-open", "active-leaf-change", "layout-change"] as const) this.registerEvent((this.app.workspace as unknown as Events).on(name, () => this.refreshNote()));
		this.refreshNote();
		this.registerEvent((this.app.workspace as unknown as Events).on("onyx:providers-changed", () => void this.refreshModels()));
		// The on-screen keyboard resizes the view. Stay on the newest message while it does.
		const resize = new ResizeObserver(() => this.following && this.scrollToBottom());
		resize.observe(this.scroller);
		this.register(() => resize.disconnect());
		// Obsidian lifts the main window above the keyboard (--keyboard-height) but a phone drawer, where Onyx lives, may still reach under it. Shrink the view so it ends at the keyboard's top; the drawer's bottom rows go under it.
		// The keyboard events fire on the main window, also when the drawer is in a window of its own (Obsidian 1.16 on Android).
		const lift = () => this.liftAboveKeyboard();
		for (const name of ["keyboardWillShow", "keyboardWillHide"]) {
			window.addEventListener(name, lift);
			this.register(() => window.removeEventListener(name, lift));
		}
		// Obsidian changes the drawer's bottom padding a moment after the keyboard event (it drops the native bottom row, which is the drawer's "has-native-bottom-bar" class). Measure again when that happens, or the view is lifted for padding that has since grown.
		this.drawerWatch = new MutationObserver(lift);
		this.register(() => this.drawerWatch?.disconnect());
		this.toLatest.toggle(false);
		this.paint();
		// The chat's database may still be opening. Do not hold up Obsidian, or the layout, for it.
		void this.refreshModels();
		void this.plugin.ready.then(
			(chat) => {
				if (this.closed) return;
				this.register(chat.onReopen(() => void this.attach()));
				return this.attach();
			},
			(error) => {
				this.sendError = `The chat could not be opened: ${errorText(error)}`;
				this.paint();
			},
		);
	}

	async onClose() {
		this.closed = true;
		this.generation++;
		window.clearTimeout(this.timer);
		await this.watch?.stop();
	}

	// ----- the watch

	/** Starts watching the conversation. Also runs after "Delete Chat…" made a new one. */
	private async attach() {
		const mine = ++this.generation;
		await this.watch?.stop();
		const conversation = (await this.plugin.ready).conversation;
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
		// A refusal such as "does not support images" is about the model, so choosing another one clears it.
		const modelKey = JSON.stringify(state.model);
		if (this.modelKey !== undefined && modelKey !== this.modelKey) this.sendError = undefined;
		this.modelKey = modelKey;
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
		this.barModel.setText(model ? `${label(model)} · ${this.providerName(model.provider)}` : (state?.model?.modelId ?? "Onyx"));

		// Markup's rule: no button when idle with nothing to send. Send with a draft, Stop while busy without one, Queue while busy with one.
		const draft = this.input.value.trim() || this.attachments.length > 0;
		const stop = busy && !draft;
		this.button.toggle(busy || !!draft);
		// Drawing an icon rebuilds its SVG, and this runs on every keystroke, so only do it when the icon changes.
		const icon = stop ? "square" : "arrow-up";
		if (icon !== this.buttonIcon) setIcon(this.button, (this.buttonIcon = icon));
		this.button.setAttr("aria-label", stop ? "Stop response" : busy ? "Queue message" : "Send message");
		this.button.toggleClass("is-stop", stop);
		this.button.disabled = !stop && (connected === false || this.importing > 0);
		this.clip.disabled = this.importing > 0;
		this.researchToggle.toggleClass("is-on", this.research);
		this.researchToggle.setAttr("aria-pressed", String(this.research));
		this.researchToggle.setAttr("title", this.research ? "Deep research is on for the next message" : "Deep research: search the web and save a cited report as a note");
		// A notice or card that appears below the messages must not sit out of sight.
		if (this.following) this.scrollToBottom();
	}

	private scrollToBottom() {
		this.scroller.scrollTop = this.scroller.scrollHeight;
		this.toLatest.toggle(false);
	}

	/** Makes the view end at the top of the on-screen keyboard (CSS reads --onyx-lift), and stays on the newest message. A view already above the keyboard gets 0. */
	private liftAboveKeyboard() {
		const view = this.contentEl;
		const follow = this.following;
		view.style.setProperty("--onyx-lift", "0px");
		// The keyboard's height is set on the main document. The view's rect is in its own window, which is another one when the drawer has its own (Android, Obsidian 1.16), so compare with that window's height.
		const keyboard = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--keyboard-height")) || 0;
		const lift = keyboard > 0 ? Math.max(0, Math.round(view.getBoundingClientRect().bottom - (view.win.innerHeight - keyboard))) : 0;
		view.style.setProperty("--onyx-lift", `${lift}px`);
		const drawer = view.closest(".workspace-drawer");
		if (drawer) this.drawerWatch?.observe(drawer, { attributes: true, attributeFilter: ["class"] });
		if (follow) this.scrollToBottom();
	}

	private growInput() {
		this.input.style.height = "auto";
		this.input.style.height = `${Math.min(this.input.scrollHeight, maxInputHeight())}px`;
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
		return this.available?.length && model ? `Connect ${this.providerName(model.provider)} or choose another model.` : "Connect a provider to start chatting with Onyx.";
	}

	private currentModel(): Model<Api> | undefined {
		const ref = this.state?.model;
		return ref ? this.plugin.models.getModel(ref.provider, ref.modelId) : undefined;
	}

	// ----- actions

	private async submit() {
		const text = this.input.value.trim();
		const sent = this.attachments;
		if ((!text && !sent.length) || this.sending || this.importing || this.chatConnected() === false) return;
		const note = this.shownNote();
		this.sending = true;
		this.sendError = undefined;
		this.following = true;
		try {
			const asked = this.research && text ? researchPrompt(text) : text;
			await (await this.plugin.ready).send(userContent(asked, note, sent));
			// A rejected send keeps the draft and the attachments; an accepted one clears them unless the user already changed them.
			if (this.input.value.trim() === text) this.input.value = "";
			this.attachments = this.attachments.filter((a) => !sent.includes(a));
			this.droppedNote = undefined;
			this.research = false;
			this.growInput();
			this.drawTray();
		} catch (error) {
			this.sendError = error instanceof ImageNotSupportedError ? error.message : `Could not send the message: ${errorText(error)}`;
		} finally {
			this.sending = false;
			this.paint();
		}
	}

	// ----- attachments and the open note

	/** A phone's picker offers the camera and gallery for images, and any other file separately. A desktop picker takes everything. */
	private openPicker(evt: MouseEvent) {
		const open = (accept: string) => {
			if (accept) this.picker.setAttribute("accept", accept);
			else this.picker.removeAttribute("accept");
			this.picker.click();
		};
		if (!Platform.isMobile) return open("");
		const menu = new Menu();
		menu.addItem((item) => item.setTitle("Photo or camera").setIcon("image").onClick(() => open("image/*")));
		menu.addItem((item) => item.setTitle("File").setIcon("file").onClick(() => open("")));
		menu.showAtMouseEvent(evt);
	}

	private async addFiles(files: File[], pasted = false) {
		if (!files.length) return;
		this.sendError = undefined;
		if (this.importing) this.sendError = "Wait for the current attachments to finish loading, then try again.";
		else if (this.attachments.length + files.length > MAX_ATTACHMENTS) this.sendError = `Attach up to ${MAX_ATTACHMENTS} files per message.`;
		if (this.sendError) return this.paint();
		this.importing++;
		this.paint();
		try {
			const loaded: Attachment[] = [];
			for (const [index, file] of files.entries()) {
				// Several pasted or gallery images keep their own numbers, so the model can tell them apart.
				const name = pasted && file.type.startsWith("image/") ? `Pasted image ${this.attachments.length + index + 1}` : file.name;
				loaded.push(await readAttachment(file, name));
			}
			this.attachments = [...this.attachments, ...loaded];
		} catch (error) {
			this.sendError = errorText(error);
		} finally {
			this.importing--;
			this.drawTray();
			this.paint();
		}
	}

	/** The open note's path, unless the user dropped it from this message. Only notes: the model reads them with its read tool. */
	private shownNote(): string | undefined {
		return this.note && this.note !== this.droppedNote ? this.note : undefined;
	}

	/** Called when another file opens. A note other than the dropped one brings the chip back. */
	private refreshNote() {
		const file = this.app.workspace.getActiveFile();
		this.note = file?.extension === "md" ? file.path : undefined;
		if (this.note !== this.droppedNote) this.droppedNote = undefined;
		this.drawTray();
	}

	/** The strip above the text: the open note first, then each attachment. */
	private drawTray() {
		const tray = this.tray;
		tray.empty();
		const note = this.shownNote();
		tray.toggle(!!note || this.research || this.attachments.length > 0);
		const chip = (cls: string, name: string, title: string, remove: () => void, lead: (el: HTMLElement) => void) => {
			const el = tray.createDiv({ cls: `onyx-chat-chip ${cls}`, attr: { title } });
			lead(el);
			el.createSpan({ cls: "onyx-chat-chip-name", text: name });
			const x = el.createEl("button", { cls: "onyx-chat-chip-remove", attr: { "aria-label": `Remove ${name}` } });
			setIcon(x, "x-circle");
			x.addEventListener("click", remove);
		};
		const icon = (name: string) => (el: HTMLElement) => setIcon(el.createSpan({ cls: "onyx-chat-chip-icon" }), name);
		if (this.research) {
			chip("is-note", "Deep research", "Deep research is on for this message", () => {
				this.research = false;
				this.drawTray();
				this.paint();
			}, icon("telescope"));
		}
		if (note) {
			chip("is-note", noteTitle(note), note, () => {
				this.droppedNote = note;
				this.drawTray();
			}, icon("file-text"));
		}
		for (const a of this.attachments) {
			const remove = () => {
				this.attachments = this.attachments.filter((x) => x !== a);
				this.drawTray();
				this.paint();
			};
			const image = a.content.find((b) => b.type === "image");
			if (image?.type !== "image") chip("", a.name, a.name, remove, icon("file"));
			else chip("is-image", a.name, a.name, remove, (el) => el.createEl("img", { cls: "onyx-chat-thumb", attr: { src: `data:${image.mimeType};base64,${image.data}`, alt: a.name } }));
		}
		if (this.following) this.scrollToBottom();
	}

	private async stop() {
		try {
			await (await this.plugin.ready).stop();
		} catch (error) {
			this.sendError = `Could not stop the response: ${errorText(error)}`;
			this.paint();
		}
	}

	private async retry() {
		this.following = true;
		try {
			await (await this.plugin.ready).retry();
		} catch (error) {
			this.sendError = `Could not retry: ${errorText(error)}`;
			this.paint();
		}
	}

	private async chooseModel(model: Model<Api>) {
		const effort = this.state?.effort as ModelThinkingLevel | undefined;
		try {
			await (await this.plugin.ready).setModel({ provider: model.provider, modelId: model.id }, effort ? clampThinkingLevel(model, effort) : undefined);
		} catch (error) {
			new Notice(`Could not switch models: ${errorText(error)}`);
		}
	}

	private async chooseEffort(level: ModelThinkingLevel) {
		const ref = this.state?.model;
		if (!ref) return;
		try {
			await (await this.plugin.ready).setModel(ref, level);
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
						this.plugin.ready.then((chat) => chat.deleteHistory()).catch((error) => new Notice(`Could not delete the chat: ${errorText(error)}`));
					}).open(),
				),
		);
		menu.showAtMouseEvent(evt);
	}
}
