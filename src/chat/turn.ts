// Draws one turn: the user's message, the work disclosure and the final answer. Elements are kept between redraws
// (matched by key) so streaming text does not reset scroll, selection or open rows.
import { Component, MarkdownRenderer, setIcon, type App } from "obsidian";
import type { ChatTool, ChatTurn, WorkItem } from "./project.ts";
import { stableEnd } from "./blocks.ts";
import { workTitle } from "./project.ts";
import { researchCard, RESEARCH_TOOL, type ResearchActions } from "./research.ts";

export interface Row<T> {
	el: HTMLElement;
	update(item: T): void;
	dispose?(): void;
}

/** Keeps `parent`'s children in the order of `items`, creating a row for a new key and dropping rows that left. */
export class KeyedList<T> {
	private rows = new Map<string, Row<T>>();
	constructor(
		private readonly parent: HTMLElement,
		private readonly create: (item: T) => Row<T>,
	) {}

	sync(items: readonly T[], keyOf: (item: T) => string) {
		const seen = new Set<string>();
		let cursor: Element | null = null;
		for (const item of items) {
			const key = keyOf(item);
			seen.add(key);
			let row = this.rows.get(key);
			if (!row) this.rows.set(key, (row = this.create(item)));
			row.update(item);
			const expected: Element | null = cursor ? cursor.nextElementSibling : this.parent.firstElementChild;
			if (row.el !== expected) this.parent.insertBefore(row.el, expected);
			cursor = row.el;
		}
		for (const [key, row] of this.rows) {
			if (seen.has(key)) continue;
			row.dispose?.();
			row.el.remove();
			this.rows.delete(key);
		}
	}

	dispose() {
		for (const row of this.rows.values()) row.dispose?.();
		this.rows.clear();
	}
}

/** Sets text only when it changed, so a redraw does not touch a node the user is selecting in. */
function setText(el: HTMLElement, text: string) {
	if (el.textContent !== text) el.textContent = text;
}

interface Drawn {
	nodes: Node[];
	component: Component;
}

/**
 * The answer, drawn by Obsidian's Markdown renderer.
 *
 * A finished answer is rendered whole, once. While it streams, the blocks that are finished are rendered once and kept, and
 * only the last, growing block is rendered again, so a long answer does not get slower as it grows. One render runs at a
 * time, and the next one waits twice as long as the last took, so a phone that renders slowly spends at most a third of its time on it.
 */
class Answer {
	readonly el: HTMLElement;
	private want = { text: "", live: false };
	private drawn?: { text: string; live: boolean };
	private running = false;
	private disposed = false;
	private nextAt = 0;
	/** What the element holds: finished blocks, then the growing tail. */
	private mode: "empty" | "live" | "final" = "empty";
	private committed = "";
	private blocks: Component[] = [];
	private tail?: Drawn;

	constructor(
		private readonly app: App,
		private readonly owner: Component,
	) {
		this.el = createDiv({ cls: "onyx-chat-answer markdown-rendered" });
	}

	/** `live` is true while the answer is still being written. */
	set(text: string, live: boolean) {
		if (text === this.want.text && live === this.want.live) return;
		this.want = { text, live };
		this.el.toggleClass("is-empty", !text);
		void this.pump();
	}

	private async pump() {
		if (this.running) return;
		this.running = true;
		try {
			for (;;) {
				if (this.want.live) await sleep(this.nextAt - performance.now());
				const { text, live } = this.want;
				if (this.disposed || (text === this.drawn?.text && live === this.drawn.live)) return;
				const started = performance.now();
				await (live ? this.renderLive(text) : this.renderFinal(text));
				this.drawn = { text, live };
				this.nextAt = performance.now() + 2 * (performance.now() - started);
			}
		} finally {
			this.running = false;
		}
	}

	private async renderLive(text: string) {
		const end = stableEnd(text);
		const reset = this.mode !== "live" || end < this.committed.length || !text.startsWith(this.committed);
		const from = reset ? 0 : this.committed.length;
		const [fresh, tail] = await Promise.all([end > from ? this.draw(text.slice(from, end)) : undefined, end < text.length ? this.draw(text.slice(end)) : undefined]);
		if (this.disposed) return this.drop(fresh, tail);
		if (reset) this.clear();
		else this.dropTail();
		this.mode = "live";
		if (fresh) {
			this.el.append(...fresh.nodes);
			this.blocks.push(fresh.component);
		}
		if (end > from || reset) this.committed = text.slice(0, end);
		if (tail) {
			this.el.append(...tail.nodes);
			this.tail = tail;
		}
	}

	private async renderFinal(text: string) {
		const whole = await this.draw(text);
		if (this.disposed) return this.drop(whole);
		this.clear();
		this.mode = "final";
		this.el.append(...whole.nodes);
		this.blocks.push(whole.component);
	}

	private async draw(text: string): Promise<Drawn> {
		const holder = createDiv();
		const component = new Component();
		this.owner.addChild(component);
		try {
			await MarkdownRenderer.render(this.app, text, holder, "", component);
		} catch (error) {
			this.owner.removeChild(component);
			throw error;
		}
		return { nodes: Array.from(holder.childNodes), component };
	}

	private drop(...drawn: (Drawn | undefined)[]) {
		for (const d of drawn) if (d) this.owner.removeChild(d.component);
	}

	private dropTail() {
		if (!this.tail) return;
		for (const node of this.tail.nodes) node.parentNode?.removeChild(node);
		this.drop(this.tail);
		this.tail = undefined;
	}

	private clear() {
		this.el.replaceChildren();
		for (const component of this.blocks) this.owner.removeChild(component);
		this.blocks = [];
		this.drop(this.tail);
		this.tail = undefined;
		this.committed = "";
	}

	dispose() {
		this.disposed = true;
		this.clear();
	}
}

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => window.setTimeout(resolve, ms)) : Promise.resolve());

function toolRow(tool: ChatTool): Row<ChatTool> {
	const el = createDiv({ cls: "onyx-chat-tool" });
	const head = el.createEl("button", { cls: "onyx-chat-tool-head clickable-icon" });
	setIcon(head.createSpan({ cls: "onyx-chat-chevron" }), "chevron-right");
	const name = head.createSpan({ cls: "onyx-chat-tool-name" });
	const status = head.createSpan({ cls: "onyx-chat-status" });
	const body = el.createDiv({ cls: "onyx-chat-tool-body" });
	const argsLabel = body.createDiv({ cls: "onyx-chat-label", text: "Arguments" });
	const args = body.createEl("pre", { cls: "onyx-chat-pre" });
	const outputLabel = body.createDiv({ cls: "onyx-chat-label", text: "Output" });
	const output = body.createEl("pre", { cls: "onyx-chat-pre" });
	let open = false;
	head.addEventListener("click", () => {
		open = !open;
		el.toggleClass("is-open", open);
		head.setAttr("aria-expanded", String(open));
	});
	head.setAttr("aria-expanded", "false");
	return {
		el,
		update(t) {
			setText(name, t.title);
			setText(status, t.status);
			status.className = `onyx-chat-status is-${t.status.toLowerCase()}`;
			const hasArgs = t.args && typeof t.args === "object" && Object.keys(t.args).length > 0;
			argsLabel.toggle(!!hasArgs);
			args.toggle(!!hasArgs);
			if (hasArgs) setText(args, JSON.stringify(t.args, null, 2));
			outputLabel.toggle(!!t.output);
			output.toggle(!!t.output);
			setText(output, t.output);
		},
	};
}

function noteRow(item: Extract<WorkItem, { kind: "commentary" | "thinking" }>): Row<WorkItem> {
	const el = createDiv({ cls: `onyx-chat-note is-${item.kind}` });
	return { el, update: (i) => i.kind !== "tool" && setText(el, i.text) };
}

function workRow(item: WorkItem): Row<WorkItem> {
	if (item.kind !== "tool") return noteRow(item);
	const row = toolRow(item.tool);
	return { el: row.el, update: (i) => i.kind === "tool" && row.update(i.tool) };
}

/** The note chip, image thumbnails and file chips of a sent message. */
function drawMedia(media: HTMLElement, turn: ChatTurn) {
	media.empty();
	media.toggle(!!turn.note || turn.attachments.length > 0);
	if (turn.note) {
		const chip = media.createDiv({ cls: "onyx-chat-chip is-note", attr: { title: turn.note } });
		setIcon(chip.createSpan({ cls: "onyx-chat-chip-icon" }), "file-text");
		chip.createSpan({ cls: "onyx-chat-chip-name", text: noteTitle(turn.note) });
	}
	for (const a of turn.attachments) {
		if (a.image) {
			media.createEl("img", { cls: "onyx-chat-thumb", attr: { src: `data:${a.image.mimeType};base64,${a.image.data}`, alt: a.name, title: a.name } });
			continue;
		}
		const chip = media.createDiv({ cls: "onyx-chat-chip", attr: { title: a.name } });
		setIcon(chip.createSpan({ cls: "onyx-chat-chip-icon" }), "file");
		chip.createSpan({ cls: "onyx-chat-chip-name", text: a.name });
	}
}

/** `Folder/My note.md` shows as `My note`. */
export const noteTitle = (path: string) => path.replace(/^.*\//, "").replace(/\.md$/i, "");

export function turnRow(app: App, owner: Component, actions: ResearchActions): (turn: ChatTurn) => Row<ChatTurn> {
	return () => {
		const el = createDiv({ cls: "onyx-chat-turn" });
		const prompt = el.createDiv({ cls: "onyx-chat-user" });
		const media = prompt.createDiv({ cls: "onyx-chat-user-media" });
		const promptText = prompt.createDiv({ cls: "onyx-chat-user-text" });
		let mediaKey = "";
		const work = el.createDiv({ cls: "onyx-chat-work" });
		const head = work.createEl("button", { cls: "onyx-chat-work-head clickable-icon", attr: { "aria-expanded": "false" } });
		setIcon(head.createSpan({ cls: "onyx-chat-chevron" }), "chevron-right");
		const title = head.createSpan({ cls: "onyx-chat-work-title" });
		const body = work.createDiv({ cls: "onyx-chat-work-body" });
		const items = new KeyedList<WorkItem>(body, workRow);
		// A deep research run gets a card of its own, outside the closed work disclosure, so its progress and Open note stay in sight.
		const cardsEl = el.createDiv({ cls: "onyx-research-cards" });
		const cards = new KeyedList<ChatTool>(cardsEl, () => researchCard(actions));
		const answer = new Answer(app, owner);
		el.appendChild(answer.el);

		// Open while Onyx works, closed when the turn ends. A click overrides that until the state changes.
		let override: boolean | undefined;
		let wasWorking: boolean | undefined;
		let turn: ChatTurn;
		const isOpen = () => override ?? turn.working;
		const paint = () => {
			work.toggleClass("is-open", isOpen());
			head.setAttr("aria-expanded", String(isOpen()));
		};
		head.addEventListener("click", () => {
			override = !isOpen();
			paint();
		});

		return {
			el,
			update(next) {
				turn = next;
				if (wasWorking !== next.working) override = undefined;
				wasWorking = next.working;
				prompt.toggle(next.prompt !== undefined);
				promptText.toggle(!!next.prompt);
				setText(promptText, next.prompt ?? "");
				const key = JSON.stringify([next.note, next.attachments.map((a) => [a.name, a.image?.data.length])]);
				if (key !== mediaKey) {
					mediaKey = key;
					drawMedia(media, next);
				}
				// Show the disclosure while working even with no work yet, so a new message gets feedback at once.
				work.toggle(next.work.length > 0 || next.working);
				work.toggleClass("is-working", next.working);
				setText(title, workTitle(next));
				items.sync(next.work, (w) => w.id);
				const runs = next.work.flatMap((w) => (w.kind === "tool" && w.tool.name === RESEARCH_TOOL ? [w.tool] : []));
				cardsEl.toggle(runs.length > 0);
				cards.sync(runs, (t) => t.id);
				answer.set(next.answer, next.working);
				paint();
			},
			dispose() {
				items.dispose();
				cards.dispose();
				answer.dispose();
			},
		};
	};
}
