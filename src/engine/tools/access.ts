// What the vault tools share: the vault's place on disk and the check that a path stays inside it.
import type { App } from "obsidian";
import { realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { resolveVaultFile, resolveVaultPath, type VaultPaths } from "./paths.ts";

export class VaultAccess {
	readonly paths: VaultPaths;
	private realBase?: Promise<string>;

	constructor(readonly app: App) {
		const adapter = app.vault.adapter as { getBasePath?: () => string };
		if (!adapter.getBasePath) throw new Error("Onyx needs a vault on disk.");
		this.paths = { base: adapter.getBasePath(), configDir: app.vault.configDir };
	}

	/** A vault-relative folder or file path from the model; "" is the vault root. */
	path(input: string | undefined): string {
		return resolveVaultPath(input ?? "", this.paths);
	}

	/** A vault-relative file path from the model. */
	file(input: string): string {
		return resolveVaultFile(input, this.paths);
	}

	/**
	 * The absolute path of a vault-relative path, after checking where it really points. A symlink in the vault that
	 * leads outside it is refused, also for a file or folder that does not exist yet (its nearest existing parent counts).
	 */
	async abs(rel: string): Promise<string> {
		const real = await (this.realBase ??= realpath(this.paths.base));
		const abs = join(this.paths.base, rel);
		let probe = abs;
		for (;;) {
			try {
				const target = await realpath(probe);
				if (target === real || target.startsWith(real + sep)) return abs;
				throw new Error(`Path is outside the vault: ${rel}`);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				const parent = dirname(probe);
				if (parent === probe) throw error;
				probe = parent;
			}
		}
	}
}
