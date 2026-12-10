// Provider status and the credential operations (sign in, save a key, disconnect). One runs at a time, as in Markup,
// so two refreshes of one rotating token never overlap. A failed access check is never a logout: the old state stays
// and the error is returned for the UI to show.
import type { CredentialStore, LoginOptions, Models } from "@earendil-works/pi-ai";
import { errorMessage, type LoginSession } from "./login-session.ts";

export const BUSY_MESSAGE = "Another provider operation is running.";

export interface ProviderStatus {
	connected: boolean;
	/** What Onyx stored for this provider. Unset when access comes from an environment variable or file. */
	stored?: "api_key" | "oauth";
	/** Where ambient access comes from, such as an environment variable. */
	source?: string;
}

export interface ProviderHooks {
	/** After a sign-in, key save or disconnect changed what is connected. */
	changed(): void;
	/** `busy` flipped, so buttons should enable or disable. */
	busy(): void;
}

export class ProviderManager {
	statuses = new Map<string, ProviderStatus>();
	loaded = false;
	busy = false;

	constructor(
		private readonly models: Models,
		private readonly credentials: CredentialStore,
		private readonly hooks: ProviderHooks,
		private readonly loginOptions?: LoginOptions,
	) {}

	/** Reads what is connected again. Returns an error message when a check failed; the old state of that provider stays. */
	async refresh(): Promise<string | undefined> {
		let error: string | undefined;
		let stored: Map<string, "api_key" | "oauth">;
		try {
			stored = new Map((await this.credentials.list()).map((info) => [info.providerId, info.type]));
		} catch (cause) {
			return `Could not read saved credentials. ${errorMessage(cause)}`;
		}
		const next = new Map<string, ProviderStatus>();
		await Promise.all(
			this.models.getProviders().map(async (provider) => {
				const kind = stored.get(provider.id);
				try {
					const check = await this.models.checkAuth(provider.id);
					next.set(provider.id, { connected: kind !== undefined || check !== undefined, stored: kind, source: kind ? undefined : check?.source });
				} catch (cause) {
					error ??= `Could not check ${provider.name}. ${errorMessage(cause)}`;
					next.set(provider.id, this.statuses.get(provider.id) ?? { connected: kind !== undefined, stored: kind });
				}
			}),
		);
		this.statuses = next;
		this.loaded = true;
		return error;
	}

	/** Browser or device sign-in, or an API key when `type` is "api_key". Returns an error to show, if any. */
	signIn(session: LoginSession, providerId: string, type: "oauth" | "api_key", apiKey?: string): Promise<string | undefined> {
		return this.operate(() => session.run(this.models, providerId, type, apiKey, this.loginOptions));
	}

	/** Removes the stored credential. Other providers and chat history stay as they are. */
	disconnect(providerId: string): Promise<string | undefined> {
		return this.operate(async () => {
			await this.models.logout(providerId);
			return true;
		});
	}

	/** `task` resolves true when credentials changed. Returns an error message, or undefined when all went well. */
	private async operate(task: () => Promise<boolean>): Promise<string | undefined> {
		if (this.busy) return BUSY_MESSAGE;
		this.busy = true;
		this.hooks.busy();
		try {
			let changed: boolean;
			try {
				changed = await task();
			} catch (cause) {
				return errorMessage(cause);
			}
			if (!changed) return undefined;
			const error = await this.refresh();
			this.hooks.changed();
			return error;
		} finally {
			this.busy = false;
			this.hooks.busy();
		}
	}
}
