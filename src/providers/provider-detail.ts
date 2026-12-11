// One provider's page inside the settings tab: sign-in, API key, disconnect. It draws every pi-ai prompt and event:
// select, text, secret and manual-code prompts, the auth URL, a device code, progress lines. Every section is one
// Obsidian `SettingGroup`: Sign in, API key, and Disconnect.
import type { AuthEvent, Provider } from "@earendil-works/pi-ai";
import { SettingGroup, setIcon, type ButtonComponent } from "obsidian";
import { isMobile } from "../platform.ts";
import { LoginSession, type Question } from "./login-session.ts";
import type { ProviderManager } from "./manager.ts";
import { autoAnswer, oauthFor } from "./sign-in-ways.ts";
import { errorRow, fillRow, onTap } from "./ui.ts";

/** Electron's `shell` on desktop, read on each call so a test can replace `openExternal`. Android has no Electron. */
function openExternal(url: string): Promise<void> {
	if (isMobile()) {
		window.open(url);
		return Promise.resolve();
	}
	const { shell } = require("electron") as { shell: { openExternal(url: string): Promise<void> } };
	return shell.openExternal(url);
}

export function statusLabel(status: { stored?: "api_key" | "oauth"; source?: string } | undefined): string | undefined {
	if (status?.stored) return status.stored === "oauth" ? "Signed in" : "API key saved";
	return status?.source ? `Using ${status.source}` : undefined;
}

export class ProviderDetail {
	readonly session: LoginSession;
	private error?: string;
	/** Which group an error belongs to: the one whose action failed. */
	private errorIn: "oauth" | "key" | "disconnect" = "oauth";
	private apiKey = "";
	private answer = "";
	private answerFor = 0;
	private focusedFor = 0;
	private confirming = false;
	private disposed = false;

	constructor(
		private readonly el: HTMLElement,
		private readonly provider: Provider,
		private readonly manager: ProviderManager,
		private readonly goBack: () => void,
	) {
		this.session = new LoginSession({ openExternal, autoAnswer, onChange: () => this.render() });
	}

	/** Cancels a running sign-in. Call when leaving the page. */
	dispose(): void {
		this.disposed = true;
		this.session.cancel();
	}

	render(): void {
		if (this.disposed) return;
		const { el, provider, manager, session } = this;
		const refocus = !!el.querySelector(".onyx-providers-prompt input:focus");
		el.empty();
		const status = manager.statuses.get(provider.id);

		const back = el.createEl("button", { cls: "onyx-back" });
		setIcon(back.createSpan({ cls: "onyx-back-icon" }), "chevron-left");
		back.createSpan({ text: "Providers" });
		back.addEventListener("click", () => this.goBack());
		el.createDiv({ cls: "onyx-detail-title", text: provider.name });
		const line = el.createDiv({ cls: "onyx-detail-status" });
		if (status?.connected) {
			line.addClass("is-connected");
			setIcon(line.createSpan({ cls: "onyx-detail-icon" }), "circle-check");
			line.createSpan({ text: statusLabel(status) ?? "Connected" });
			if (!status.stored) el.createDiv({ cls: "onyx-detail-note", text: "Set outside Onyx, so there is nothing to disconnect here." });
		} else {
			line.createSpan({ text: "Not connected" });
		}

		const groups: Partial<Record<"oauth" | "key" | "disconnect", SettingGroup>> = {};
		const oauth = oauthFor(provider);
		if (oauth) {
			const group = (groups.oauth = new SettingGroup(el).setHeading(oauth.name === provider.name ? "Sign in" : oauth.name));
			if (session.running) {
				this.renderRunning(group, refocus);
			} else {
				group.addSetting((setting) =>
					setting
						.setName(oauth.isSubscription ? "Sign in with your subscription" : "Sign in")
						.addButton((button) => button.setButtonText(oauth.loginLabel ?? "Sign in").setCta().onClick(() => void this.signIn())),
				);
			}
		}

		const apiKey = provider.auth.apiKey;
		if (apiKey?.login && !session.running) {
			const group = (groups.key = new SettingGroup(el).setHeading("API key"));
			let save: ButtonComponent | undefined;
			group.addSetting((setting) => {
				setting.settingEl.addClass("onyx-keyrow");
				setting.infoEl.remove();
				setting
					.addText((text) => {
						text.inputEl.type = "password";
						text.inputEl.autocomplete = "off";
						text.inputEl.spellcheck = false;
						text.setPlaceholder("API key")
							.setValue(this.apiKey)
							.onChange((value) => {
								this.apiKey = value;
								this.markSave(save);
							});
						text.inputEl.addEventListener("keydown", (event) => {
							if (event.key === "Enter") void this.saveKey();
						});
					})
					.addButton((button) => {
						save = button;
						button.setButtonText("Save").onClick(() => void this.saveKey());
						this.markSave(button);
					});
			});
			el.createDiv({ cls: "onyx-providers-footnote", text: "Saving a key replaces the current sign-in on this device." });
		}

		if (status?.connected && status.stored) {
			const group = (groups.disconnect = new SettingGroup(el));
			group.addSetting((setting) => (this.confirming ? this.renderConfirm(setting.settingEl) : this.renderDisconnect(setting.settingEl)));
		}

		const error = this.error ?? session.error;
		if (error) {
			const group = groups[this.errorIn] ?? groups.oauth ?? groups.key ?? groups.disconnect ?? new SettingGroup(el);
			group.addSetting((setting) => errorRow(setting, error));
		}
	}

	/** The Save button is a primary button only while the field has text. */
	private markSave(save: ButtonComponent | undefined): void {
		if (!save) return;
		const ready = !!this.apiKey.trim();
		save.setDisabled(!ready);
		if (ready) save.setCta();
		else save.removeCta();
	}

	private renderDisconnect(row: HTMLElement): void {
		row.empty();
		row.addClasses(["onyx-row", "onyx-danger"]);
		row.createDiv({ cls: "onyx-row-name", text: "Disconnect" });
		if (this.manager.busy) {
			row.addClass("is-disabled");
			return;
		}
		onTap(row, () => {
			this.confirming = true;
			this.render();
		});
	}

	private renderConfirm(row: HTMLElement): void {
		row.empty();
		row.addClass("onyx-providers-confirm");
		row.createEl("p", {
			text: "Removes this provider's credential from this device. Other providers and chat history stay unchanged. This does not cancel your subscription.",
		});
		const actions = row.createDiv({ cls: "onyx-actions" });
		actions.createEl("button", { text: "Cancel", cls: "onyx-quiet" }).addEventListener("click", () => {
			this.confirming = false;
			this.render();
		});
		actions.createEl("button", { text: "Disconnect", cls: "mod-warning" }).addEventListener("click", () => void this.disconnect());
	}

	private renderRunning(group: SettingGroup, refocus: boolean): void {
		const { session } = this;
		const question = session.question;
		// A pasted code is only a way around the browser, so that prompt does not turn the status into "input needed".
		const blocking = question !== undefined && !(question.prompt.type === "manual_code" && session.browserOpened);
		// A shown device code or sign-in page means the flow now waits for the user, not for the network.
		const waiting = session.browserOpened || session.events.some((e) => e.type === "device_code" || e.type === "auth_url");
		group.addSetting((setting) => {
			const flow = setting.settingEl;
			flow.empty();
			flow.addClass("onyx-providers-flow");
			const head = flow.createDiv({ cls: "onyx-providers-status" });
			if (!blocking) head.createSpan({ cls: "onyx-spinner" });
			head.createSpan({ text: blocking ? "Your input is needed." : waiting ? "Waiting for sign-in…" : "Connecting…" });
			if (waiting && !blocking && !session.events.some((e) => e.type === "auth_url" && e.instructions)) {
				flow.createDiv({ cls: "onyx-flow-help", text: "Complete sign-in in your browser, then return to Obsidian." });
			}
			for (const event of session.events) this.renderEvent(flow, event);
			const submit = question ? this.renderQuestion(flow, question, refocus) : undefined;
			const actions = flow.createDiv({ cls: "onyx-actions" });
			actions.createEl("button", { text: "Cancel", cls: "onyx-quiet" }).addEventListener("click", () => session.cancel());
			if (submit) actions.createEl("button", { text: "Continue", cls: "mod-cta" }).addEventListener("click", submit);
		});
	}

	private renderEvent(el: HTMLElement, event: AuthEvent): void {
		const { session } = this;
		const box = el.createDiv({ cls: `onyx-providers-event onyx-providers-event-${event.type}` });
		// One primary button at a time: while a prompt has its own Continue, the page buttons are plain.
		const primary = session.question === undefined || session.question.prompt.type === "select" ? "mod-cta" : "";
		switch (event.type) {
			case "info":
				box.createDiv({ cls: "onyx-flow-help", text: event.message });
				for (const link of event.links ?? []) {
					box.createEl("button", { text: link.label ?? link.url }).addEventListener("click", () => void session.openUrl(link.url));
				}
				break;
			case "auth_url":
				if (event.instructions) box.createDiv({ cls: "onyx-flow-help", text: event.instructions });
				box.createEl("button", { text: "Open sign-in page", cls: primary }).addEventListener("click", () => void session.openUrl(event.url));
				break;
			case "device_code": {
				box.createDiv({ cls: "onyx-flow-help", text: "Enter this code in your browser:" });
				const code = box.createDiv({ cls: "onyx-providers-code", text: event.userCode });
				const buttons = box.createDiv({ cls: "onyx-providers-buttons" });
				const copy = buttons.createEl("button", { text: "Copy code" });
				const copyCode = () => void navigator.clipboard.writeText(event.userCode).then(() => copy.setText("Copied"), () => copy.setText("Copy failed"));
				copy.addEventListener("click", copyCode);
				code.addEventListener("click", copyCode);
				buttons.createEl("button", { text: pageLabel(event.verificationUri), cls: primary }).addEventListener("click", () => void session.openUrl(event.verificationUri));
				break;
			}
			case "progress":
				box.createDiv({ cls: "onyx-flow-help", text: event.message });
				break;
		}
	}

	/** Draws the pending question. Returns the "Continue" action for a text or secret prompt, undefined for a choice. */
	private renderQuestion(el: HTMLElement, question: Question, refocus: boolean): (() => void) | undefined {
		const { prompt } = question;
		const card = el.createDiv({ cls: "onyx-providers-prompt" });
		card.createEl("p", { text: prompt.message });
		if (prompt.type === "select") {
			for (const option of prompt.options) {
				const row = card.createDiv({ cls: "onyx-providers-option" });
				fillRow(row, { name: option.label, sub: option.description });
				onTap(row, () => this.session.respond(question.id, option.id));
			}
			return undefined;
		}
		if (this.answerFor !== question.id) {
			this.answerFor = question.id;
			this.answer = "";
		}
		const input = card.createEl("input", { type: prompt.type === "secret" ? "password" : "text", placeholder: prompt.placeholder ?? "" });
		input.value = this.answer;
		input.autocomplete = "off";
		input.spellcheck = false;
		input.addEventListener("input", () => (this.answer = input.value));
		const submit = () => {
			const value = this.answer;
			this.answer = "";
			this.session.respond(question.id, value);
		};
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") submit();
		});
		if (this.focusedFor !== question.id || refocus) {
			this.focusedFor = question.id;
			input.focus();
		}
		return submit;
	}

	private async signIn(): Promise<void> {
		this.error = undefined;
		this.errorIn = "oauth";
		this.error = await this.manager.signIn(this.session, this.provider.id, "oauth");
		this.render();
	}

	private async saveKey(): Promise<void> {
		const key = this.apiKey.trim();
		if (!key) return;
		this.apiKey = "";
		this.error = undefined;
		this.errorIn = "key";
		this.error = await this.manager.signIn(this.session, this.provider.id, "api_key", key);
		this.render();
	}

	private async disconnect(): Promise<void> {
		this.confirming = false;
		this.session.error = undefined;
		this.errorIn = "disconnect";
		this.error = await this.manager.disconnect(this.provider.id);
		this.render();
	}
}

/** "Open github.com" for a device-code page, or "Open page" when the address does not parse. */
function pageLabel(url: string): string {
	try {
		return `Open ${new URL(url).hostname}`;
	} catch {
		return "Open page";
	}
}
