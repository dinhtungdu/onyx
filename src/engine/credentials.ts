// The one credential store Onyx owns: `<ONYX_HOME>/credentials.json`, mode 600, written atomically.
//
// Obsidian's SecretStorage (1.11.4+) was considered and rejected: it can get, set and list, but not delete, so a
// disconnected provider would stay behind. It is also shared with every plugin.
//
// Rules copied from Markup's fix for lost rotated tokens:
//  - `modify` runs one call at a time per provider, so overlapping refreshes can't use a rotated refresh token twice.
//  - A callback that returns `undefined` means "unchanged", never "delete". Logout is the separate `delete`.
// The file is read again on every operation, so a second Obsidian window that refreshed a token is not overwritten.
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { onyxHome } from "./home.ts";

type Records = Record<string, Credential>;

export class FileCredentialStore implements CredentialStore {
	private readonly file: string;
	private readonly chains = new Map<string, Promise<unknown>>();
	private fileChain: Promise<unknown> = Promise.resolve();

	constructor(file = join(onyxHome(), "credentials.json")) {
		this.file = file;
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		return (await this.load())[providerId];
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		return Object.entries(await this.load()).map(([providerId, credential]) => ({ providerId, type: credential.type }));
	}

	modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		return this.enqueue(providerId, async () => {
			options?.signal?.throwIfAborted();
			const current = (await this.load())[providerId];
			const next = await fn(current);
			options?.signal?.throwIfAborted();
			if (next === undefined) return current;
			await this.update((records) => {
				records[providerId] = next;
			});
			return next;
		});
	}

	delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		return this.enqueue(providerId, async () => {
			options?.signal?.throwIfAborted();
			await this.update((records) => {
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

	private async load(): Promise<Records> {
		try {
			return JSON.parse(await readFile(this.file, "utf8")) as Records;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
			throw error;
		}
	}

	/** Read, change and write the file as one step, one at a time, so two providers never overwrite each other. */
	private update(change: (records: Records) => void): Promise<void> {
		const run = this.fileChain.catch(() => {}).then(async () => {
			const records = await this.load();
			change(records);
			await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
			const temp = `${this.file}.${process.pid}.tmp`;
			await writeFile(temp, JSON.stringify(records, null, "\t"), { mode: 0o600 });
			await chmod(temp, 0o600);
			await rename(temp, this.file);
		});
		this.fileChain = run;
		return run;
	}
}
