// The chat's side of deep_research: the composer's toggle text, and the card that shows a run in the turn (live steps,
// sources against the limit and a Stop button while it runs; the source count and Open note once it is saved).
import { setIcon } from "obsidian";
import type { Progress } from "../engine/tools/deep-research.ts";
import type { ChatTool } from "./project.ts";
import type { Row } from "./turn.ts";

export const RESEARCH_TOOL = "deep_research";
/** The toggle sends the message with this prefix; typing it does the same. The tool's description tells the model what it means. */
export const RESEARCH_PREFIX = "Deep research: ";

/** The message as the toggle sends it: with the prefix, once. */
export function researchPrompt(text: string): string {
	const trimmed = text.trim();
	return trimmed.toLowerCase().startsWith(RESEARCH_PREFIX.trim().toLowerCase()) ? trimmed : RESEARCH_PREFIX + trimmed;
}

/** The progress a deep_research call reported, or undefined before it reported any. */
export function progressOf(tool: ChatTool): Progress | undefined {
	const d = tool.details as Partial<Progress> | undefined;
	return d && typeof d.topic === "string" && d.caps && typeof d.startedAt === "number" ? (d as Progress) : undefined;
}

/** 83 seconds is `1:23`. */
export const clock = (seconds: number) => `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.floor(Math.max(0, seconds) % 60)).padStart(2, "0")}`;

/** How a finished run ended, from the call's status. A call nobody runs any more, or one that was aborted, was stopped. */
export function researchEnd(tool: ChatTool): "running" | "saved" | "failed" | "stopped" {
	if (tool.status === "Pending" || tool.status === "Running") return "running";
	if (tool.status === "Done" && progressOf(tool)?.note) return "saved";
	if (tool.status === "Failed" && !/abort|stopped/i.test(tool.output)) return "failed";
	return "stopped";
}

export interface ResearchActions {
	stop(): void;
	open(path: string): void;
}

function setText(el: HTMLElement, text: string) {
	if (el.textContent !== text) el.textContent = text;
}

export function researchCard(actions: ResearchActions): Row<ChatTool> {
	const el = createDiv({ cls: "onyx-research" });
	const head = el.createDiv({ cls: "onyx-research-head" });
	setIcon(head.createSpan({ cls: "onyx-research-icon" }), "telescope");
	head.createSpan({ cls: "onyx-research-label", text: "Deep research" });
	const elapsed = head.createSpan({ cls: "onyx-research-time" });
	const title = el.createDiv({ cls: "onyx-research-title" });
	const step = el.createDiv({ cls: "onyx-research-step" });
	const bar = el.createDiv({ cls: "onyx-research-bar", attr: { role: "progressbar", "aria-label": "Sources read" } });
	const fill = bar.createDiv({ cls: "onyx-research-fill" });
	const count = el.createDiv({ cls: "onyx-research-count" });
	const ended = el.createDiv({ cls: "onyx-research-ended" });
	const buttons = el.createDiv({ cls: "onyx-research-buttons" });
	const stop = buttons.createEl("button", { cls: "onyx-research-button", text: "Stop" });
	const open = buttons.createEl("button", { cls: "onyx-research-button mod-cta", text: "Open note" });

	let current: ChatTool | undefined;
	let timer: number | undefined;
	const tick = () => {
		const progress = current && progressOf(current);
		if (progress) setText(elapsed, `${clock((Date.now() - progress.startedAt) / 1000)} / ${progress.caps.minutes}:00`);
	};
	stop.addEventListener("click", () => {
		stop.disabled = true;
		setText(stop, "Stopping…");
		actions.stop();
	});
	open.addEventListener("click", () => {
		const note = current && progressOf(current)?.note;
		if (note) actions.open(note);
	});

	return {
		el,
		update(tool) {
			current = tool;
			const progress = progressOf(tool);
			const end = researchEnd(tool);
			const running = end === "running";
			el.dataset.state = end;
			setText(title, progress?.title ?? progress?.topic ?? "Starting research…");
			if (running && timer === undefined) timer = window.setInterval(tick, 1000);
			if (!running && timer !== undefined) {
				window.clearInterval(timer);
				timer = undefined;
			}
			// A finished run shows its total time; a running one counts up against the limit.
			if (running) tick();
			else if (progress) setText(elapsed, clock(((progress.finishedAt ?? Date.now()) - progress.startedAt) / 1000));
			else setText(elapsed, "");

			step.toggle(running && !!progress);
			bar.toggle(running && !!progress);
			count.toggle(running && !!progress);
			stop.toggle(running);
			if (running && !stop.disabled) setText(stop, "Stop");
			if (running && progress) {
				setText(step, progress.step);
				const read = Math.min(progress.sourcesRead, progress.caps.sources);
				fill.style.width = `${(100 * read) / progress.caps.sources}%`;
				bar.setAttr("aria-valuenow", String(read));
				bar.setAttr("aria-valuemax", String(progress.caps.sources));
				setText(count, `${progress.sourcesRead} of ${progress.caps.sources} sources · ${progress.queriesDone} of ${Math.max(progress.queriesPlanned, progress.queriesDone)} searches`);
			}

			ended.toggle(!running);
			open.toggle(end === "saved");
			if (end === "saved" && progress) {
				const parts = [`${progress.sourcesRead} sources`];
				if (progress.cited !== undefined) parts.push(`${progress.cited} cited`);
				if (progress.stoppedEarly) parts.push(progress.stoppedEarly);
				setText(ended, `${parts.join(" · ")}\nSaved to ${progress.note}`);
			} else if (end === "failed") setText(ended, tool.output.trim().split("\n\n")[0] || "The research failed."); // not the whole report, which a failed save puts after it
			else if (end === "stopped") setText(ended, "Stopped. Nothing was saved.");
		},
		dispose() {
			window.clearInterval(timer);
		},
	};
}
