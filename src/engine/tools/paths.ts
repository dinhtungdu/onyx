// Path rules for the vault tools. Pure, so they run in plain unit tests. Every tool path is vault-relative:
// "Daily/12-02.md". A leading "/" means the vault root, as in Markup. "" is the vault root itself.

export interface VaultPaths {
	/** The vault's folder on disk. An absolute path that starts with it is accepted and made relative. */
	base: string;
	/** `app.vault.configDir`, usually ".obsidian". Tools never read or write inside it. */
	configDir: string;
}

/** Turns what the model typed into a clean vault-relative path, or throws a message the model can act on. */
export function resolveVaultPath(input: string, { base, configDir }: VaultPaths): string {
	let path = input.trim().replace(/\\/g, "/");
	const root = base.replace(/\\/g, "/").replace(/\/+$/, "");
	if (root && (path === root || path.startsWith(`${root}/`))) path = path.slice(root.length);
	if (/^[a-zA-Z]:\//.test(path)) throw new Error(`Path must be inside the vault: ${input}`);
	const parts: string[] = [];
	for (const part of path.split("/")) {
		if (part === "..") throw new Error(`Path must stay inside the vault: ${input}`);
		if (part !== "" && part !== ".") parts.push(part);
	}
	const rel = parts.join("/");
	if (isConfigPath(rel, configDir)) throw new Error(`The vault's config folder is off limits: ${input}`);
	return rel;
}

/** True for the config folder and everything in it. Compared without case, as macOS and Windows disks are. */
export function isConfigPath(rel: string, configDir: string): boolean {
	const config = configDir.toLowerCase();
	const lower = rel.toLowerCase();
	return lower === config || lower.startsWith(`${config}/`);
}

/** Like `resolveVaultPath`, for tools that need a file, not the root. */
export function resolveVaultFile(input: string, paths: VaultPaths): string {
	const rel = resolveVaultPath(input, paths);
	if (!rel) throw new Error("A file path is required.");
	return rel;
}

/** True when the path, or any folder above it, starts with a dot. Obsidian's index skips these. */
export function isHidden(rel: string): boolean {
	return rel.split("/").some((part) => part.startsWith("."));
}
