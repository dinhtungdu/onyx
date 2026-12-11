// The one credential store Onyx owns: Obsidian's per-vault local storage (`app.loadLocalStorage`), so credentials stay on
// this device and a vault synced to another device does not carry them. That also works on Android, which has no Node.
//
// Obsidian's SecretStorage (1.11.4+) was considered and rejected: it can get, set and list, but not delete, so a
// disconnected provider would stay behind. It is also shared with every plugin.
//
// Rules copied from Markup's fix for lost rotated tokens:
//  - `modify` runs one call at a time per provider, so overlapping refreshes can't use a rotated refresh token twice.
//  - A callback that returns `undefined` means "unchanged", never "delete". Logout is the separate `delete`.
// Local storage is read again on every operation, so a change made by another store on the same vault is not overwritten.
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";

type Records = Record<string, Credential>;

/** The two `App` methods the store needs. */
export interface LocalStorageApp {
	loadLocalStorage(key: string): any | null;
	saveLocalStorage(key: string, data: unknown | null): void;
}

const KEY = "onyx-credentials";

export class LocalCredentialStore implements CredentialStore {
	private readonly chains = new Map<string, Promise<unknown>>();

	constructor(private readonly app: LocalStorageApp) {}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		return this.load()[providerId];
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		return Object.entries(this.load()).map(([providerId, credential]) => ({ providerId, type: credential.type }));
	}

	modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		return this.enqueue(providerId, async () => {
			options?.signal?.throwIfAborted();
			const current = this.load()[providerId];
			const next = await fn(current);
			options?.signal?.throwIfAborted();
			if (next === undefined) return current;
			this.update((records) => {
				records[providerId] = next;
			});
			return next;
		});
	}

	delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		return this.enqueue(providerId, async () => {
			options?.signal?.throwIfAborted();
			this.update((records) => {
				delete records[providerId];
			});
		});
	}

	private enqueue<T>(providerId: string, task: () => Promise<T>): Promise<T> {
		const previous = this.chains.get(providerId) ?? Promise.resolve();
		const run = previous.catch(() => {}).then(task);
		const tail = run.catch(() => {});
		this.chains.set(providerId, tail);
		void tail.then(() => {
			if (this.chains.get(providerId) === tail) this.chains.delete(providerId);
		});
		return run;
	}

	private load(): Records {
		return (this.app.loadLocalStorage(KEY) as Records | null) ?? {};
	}

	/** Read, change and write as one synchronous step, so two providers never overwrite each other. */
	private update(change: (records: Records) => void): void {
		const records = this.load();
		change(records);
		this.app.saveLocalStorage(KEY, Object.keys(records).length ? records : null);
	}
}
