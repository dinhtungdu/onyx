// One sign-in or API-key login, seen from the settings UI. It answers pi-ai's `AuthInteraction`: it keeps the pending
// question, the events (auth URL, device code, progress) and the error, and tells the UI when any of them change.
// It knows nothing about Obsidian, so unit tests can drive it with a fake `Models`.
import type { AuthEvent, AuthInteraction, AuthPrompt, AuthType, LoginOptions, Models } from "@earendil-works/pi-ai";

export interface Question {
	readonly id: number;
	readonly prompt: AuthPrompt;
}

interface Pending {
	readonly id: number;
	resolve(value: string): void;
	reject(reason: Error): void;
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class LoginSession {
	question?: Question;
	events: AuthEvent[] = [];
	running = false;
	error?: string;
	/** True once a sign-in page was opened, so the UI can say it is waiting for the browser. */
	browserOpened = false;
	private pending?: Pending;
	private controller?: AbortController;
	private nextId = 1;

	constructor(
		private readonly deps: {
			openExternal(url: string): Promise<unknown> | void;
			onChange(): void;
			/** Answers a prompt for the user, or returns undefined to show it. */
			autoAnswer?(providerId: string, prompt: AuthPrompt): string | undefined;
		},
	) {}

	/**
	 * Runs `models.login`. Resolves `true` when a credential was saved, `false` when the user cancelled or it failed
	 * (`error` says why). `secret` answers the first secret prompt, so the API key field needs no second step.
	 */
	async run(models: Models, providerId: string, type: AuthType, secret?: string, options?: LoginOptions): Promise<boolean> {
		if (this.running) return false;
		const controller = new AbortController();
		this.controller = controller;
		this.question = undefined;
		this.events = [];
		this.error = undefined;
		this.browserOpened = false;
		this.running = true;
		let secretPending = secret !== undefined;
		const interaction: AuthInteraction = {
			signal: controller.signal,
			prompt: (prompt) => {
				const auto = this.deps.autoAnswer?.(providerId, prompt);
				if (auto !== undefined) return Promise.resolve(auto);
				if (secretPending && prompt.type === "secret") {
					secretPending = false;
					return Promise.resolve(secret as string);
				}
				return this.ask(prompt, controller.signal);
			},
			notify: (event) => {
				if (controller.signal.aborted) return;
				this.events.push(event);
				if (event.type === "auth_url") void this.openUrl(event.url);
				this.deps.onChange();
			},
		};
		this.deps.onChange();
		try {
			await models.login(providerId, type, interaction, options);
			this.error = undefined;
			return true;
		} catch (error) {
			if (!controller.signal.aborted) this.error = errorMessage(error);
			return false;
		} finally {
			this.drop();
			this.running = false;
			this.controller = undefined;
			this.deps.onChange();
		}
	}

	/** Answers the pending question once. An id from an earlier or cancelled question is ignored. */
	respond(id: number, value: string): void {
		const pending = this.pending;
		if (!pending || pending.id !== id) return;
		this.pending = undefined;
		this.question = undefined;
		pending.resolve(value);
		this.deps.onChange();
	}

	/** Aborts the whole flow through its signal; pi-ai then closes its loopback server. */
	cancel(): void {
		this.controller?.abort();
		this.drop();
	}

	/** Opens a provider page in the system browser. Only http and https. */
	async openUrl(url: string): Promise<void> {
		try {
			if (!/^https?:\/\//i.test(url)) throw new Error("The provider returned an unsupported sign-in URL.");
			await this.deps.openExternal(url);
			this.browserOpened = true;
		} catch (error) {
			this.error = error instanceof Error && error.message.startsWith("The provider") ? error.message : "Could not open the provider's sign-in page.";
		}
		this.deps.onChange();
	}

	private ask(prompt: AuthPrompt, flow: AbortSignal): Promise<string> {
		if (flow.aborted || prompt.signal?.aborted) return Promise.reject(new Error("Sign-in cancelled."));
		this.drop(); // an older question nobody answered
		return new Promise<string>((resolve, reject) => {
			const pending: Pending = { id: this.nextId++, resolve, reject };
			this.pending = pending;
			this.question = { id: pending.id, prompt };
			// A flow cancels its own prompt when something else wins, such as the loopback callback.
			prompt.signal?.addEventListener("abort", () => this.drop(pending), { once: true });
			this.deps.onChange();
		});
	}

	/** Rejects the pending question, if it is `only` (or any when omitted). */
	private drop(only?: Pending): void {
		const pending = this.pending;
		if (!pending || (only && only !== pending)) return;
		this.pending = undefined;
		this.question = undefined;
		pending.reject(new Error("Sign-in cancelled."));
		this.deps.onChange();
	}
}
