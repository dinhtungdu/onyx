// What the vault tools share: the path rules and the desktop-only checks for symlinks.
import type { App } from "obsidian";
import { isMobile } from "../../platform.ts";
import { resolveVaultFile, resolveVaultPath, type VaultPaths } from "./paths.ts";

export class VaultAccess {
	readonly paths: VaultPaths;
	private realBase?: Promise<string>;

	constructor(readonly app: App) {
		const adapter = app.vault.adapter as { getBasePath?: () => string };
		this.paths = { base: adapter.getBasePath?.() ?? "", configDir: app.vault.configDir };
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
	 * Refuses a path that leaves the vault through a symlink, also for a file or folder that does not exist yet (its
	 * nearest existing parent counts). Desktop only: Android has no Node, and its vault has no symlinks to follow.
	 */
	async check(rel: string): Promise<void> {
		if (isMobile()) return;
		// Loaded here, not at the top, so the plugin loads on Android, which has no Node.
		const { realpath } = await import("node:fs/promises");
		const { dirname, join, sep } = await import("node:path");
		const real = await (this.realBase ??= realpath(this.paths.base));
		let probe = join(this.paths.base, rel);
		for (;;) {
			try {
				const target = await realpath(probe);
				if (target === real || target.startsWith(real + sep)) return;
				throw new Error(`Path is outside the vault: ${rel}`);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				const parent = dirname(probe);
				if (parent === probe) throw error;
				probe = parent;
			}
		}
	}

	/** True when the path is itself a symlink. Listings skip these. Desktop only, like `check`. */
	async isSymlink(rel: string): Promise<boolean> {
		if (isMobile()) return false;
		const { lstat } = await import("node:fs/promises");
		const { join } = await import("node:path");
		return (await lstat(join(this.paths.base, rel)).catch(() => undefined))?.isSymbolicLink() ?? false;
	}
}
