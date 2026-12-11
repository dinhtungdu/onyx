// One provider's page inside the settings tab: sign-in, API key, disconnect. It draws every pi-ai prompt and event:
// select, text, secret and manual-code prompts, the auth URL, a device code, progress lines.
import type { AuthEvent, Provider } from "@earendil-works/pi-ai";
import { Setting } from "obsidian";
import { isMobile } from "../platform.ts";
import { LoginSession, type Question } from "./login-session.ts";
import type { ProviderManager } from "./manager.ts";
import { autoAnswer, oauthFor } from "./sign-in-ways.ts";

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
		const label = statusLabel(status);

		new Setting(el)
			.setName(provider.name)
			.setHeading()
			.addButton((button) => button.setButtonText("← Providers").onClick(() => this.goBack()));

		if (status?.connected && label) {
			const row = new Setting(el).setName(label);
			if (status.stored) {
				row.setDesc("Stored on this device.").addButton((button) =>
					button
						.setButtonText("Disconnect…")
						.setWarning()
						.setDisabled(manager.busy)
						.onClick(() => {
							this.confirming = true;
							this.render();
						}),
				);
			} else {
				row.setDesc("Set outside Onyx, so there is nothing to disconnect here.");
			}
			if (this.confirming && status.stored) this.renderConfirm();
		}

		const oauth = oauthFor(provider);
		if (oauth) {
			new Setting(el).setName(oauth.name === provider.name ? "Sign in" : oauth.name).setHeading();
			if (session.running) {
				this.renderRunning(refocus);
			} else {
				new Setting(el)
					.setName(oauth.isSubscription ? "Sign in with your subscription" : "Sign in")
					.addButton((button) =>
						button
							.setButtonText(oauth.loginLabel ?? "Sign In")
							.setCta()
							.onClick(() => void this.signIn()),
					);
			}
		}

		const apiKey = provider.auth.apiKey;
		if (apiKey?.login && !session.running) {
			let save: { setDisabled(disabled: boolean): unknown } | undefined;
			new Setting(el)
				.setName(apiKey.name)
				.setDesc("Saving a key replaces this provider's current sign-in on this device.")
				.addText((text) => {
					text.inputEl.type = "password";
					text.inputEl.autocomplete = "off";
					text.inputEl.spellcheck = false;
					text.setPlaceholder("API key")
						.setValue(this.apiKey)
						.onChange((value) => {
							this.apiKey = value;
							save?.setDisabled(!value.trim());
						});
					text.inputEl.addEventListener("keydown", (event) => {
						if (event.key === "Enter") void this.saveKey();
					});
				})
				.addButton((button) => {
					save = button;
					button.setButtonText("Save API Key").setDisabled(!this.apiKey.trim()).onClick(() => void this.saveKey());
				});
		}

		const error = this.error ?? session.error;
		if (error) el.createDiv({ cls: "onyx-providers-error", text: error });
	}

	private renderConfirm(): void {
		const box = this.el.createDiv({ cls: "onyx-providers-confirm" });
		box.createEl("p", {
			text: "Removes this provider's credential from this device. Other providers and chat history stay unchanged. This does not cancel your subscription.",
		});
		const buttons = box.createDiv({ cls: "onyx-providers-buttons" });
		buttons.createEl("button", { text: "Disconnect", cls: "mod-warning" }).addEventListener("click", () => void this.disconnect());
		buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => {
			this.confirming = false;
			this.render();
		});
	}

	private renderRunning(refocus: boolean): void {
		const { session } = this;
		const flow = this.el.createDiv({ cls: "onyx-providers-flow" });
		const question = session.question;
		// A pasted code is only a way around the browser, so that prompt does not turn the status into "input needed".
		const blocking = question !== undefined && !(question.prompt.type === "manual_code" && session.browserOpened);
		// A shown device code or sign-in page means the flow now waits for the user, not for the network.
		const waiting = session.browserOpened || session.events.some((e) => e.type === "device_code" || e.type === "auth_url");
		flow.createDiv({
			cls: "onyx-providers-status",
			text: blocking ? "Your input is needed." : waiting ? "Waiting for sign-in…" : "Connecting…",
		});
		if (waiting && !blocking && !session.events.some((e) => e.type === "auth_url" && e.instructions)) {
			flow.createDiv({ cls: "setting-item-description", text: "Complete sign-in in your browser, then return to Obsidian." });
		}
		for (const event of session.events) this.renderEvent(flow, event);
		if (question) this.renderQuestion(flow, question, refocus);
		flow.createEl("button", { text: "Cancel sign-in" }).addEventListener("click", () => session.cancel());
	}

	private renderEvent(el: HTMLElement, event: AuthEvent): void {
		const { session } = this;
		const box = el.createDiv({ cls: `onyx-providers-event onyx-providers-event-${event.type}` });
		switch (event.type) {
			case "info":
				box.createDiv({ text: event.message });
				for (const link of event.links ?? []) {
					box.createEl("button", { text: link.label ?? link.url }).addEventListener("click", () => void session.openUrl(link.url));
				}
				break;
			case "auth_url":
				if (event.instructions) box.createDiv({ cls: "setting-item-description", text: event.instructions });
				box.createEl("button", { text: "Open sign-in page" }).addEventListener("click", () => void session.openUrl(event.url));
				break;
			case "device_code": {
				box.createDiv({ cls: "setting-item-description", text: "Enter this code in your browser:" });
				box.createDiv({ cls: "onyx-providers-code", text: event.userCode });
				const buttons = box.createDiv({ cls: "onyx-providers-buttons" });
				const copy = buttons.createEl("button", { text: "Copy code" });
				copy.addEventListener("click", () => {
					void navigator.clipboard.writeText(event.userCode).then(() => copy.setText("Copied"), () => copy.setText("Select the code and copy it"));
				});
				buttons.createEl("button", { text: "Open verification page" }).addEventListener("click", () => void session.openUrl(event.verificationUri));
				break;
			}
			case "progress":
				box.createDiv({ cls: "setting-item-description", text: event.message });
				break;
		}
	}

	private renderQuestion(el: HTMLElement, question: Question, refocus: boolean): void {
		const { prompt } = question;
		const card = el.createDiv({ cls: "onyx-providers-prompt" });
		card.createEl("p", { text: prompt.message });
		if (prompt.type === "select") {
			for (const option of prompt.options) {
				const button = card.createEl("button", { cls: "onyx-providers-option", text: option.label });
				if (option.description) button.createDiv({ cls: "setting-item-description", text: option.description });
				button.addEventListener("click", () => this.session.respond(question.id, option.id));
			}
			return;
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
		card.createEl("button", { text: "Continue", cls: "mod-cta" }).addEventListener("click", submit);
		if (this.focusedFor !== question.id || refocus) {
			this.focusedFor = question.id;
			input.focus();
		}
	}

	private async signIn(): Promise<void> {
		this.error = undefined;
		this.error = await this.manager.signIn(this.session, this.provider.id, "oauth");
		this.render();
	}

	private async saveKey(): Promise<void> {
		const key = this.apiKey.trim();
		if (!key) return;
		this.apiKey = "";
		this.error = undefined;
		this.error = await this.manager.signIn(this.session, this.provider.id, "api_key", key);
		this.render();
	}

	private async disconnect(): Promise<void> {
		this.confirming = false;
		this.session.error = undefined;
		this.error = await this.manager.disconnect(this.provider.id);
		this.render();
	}
}
