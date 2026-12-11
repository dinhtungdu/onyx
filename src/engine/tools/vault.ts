// Alfred's vault tools: list_files, search, read, write, edit and delete_note, plus the prompt sections that go with
// them. Paths are vault-relative. Writes go through Obsidian (vault.process, vault.modify, fileManager.trashFile) so
// open editors update and the user's trash setting applies. Listing, searching and reading use `vault.adapter`, which
// works on desktop and Android and also sees hidden folders. No Node here; the symlink checks are in access.ts.
import { arr, obj, opt, num, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, section, type Extension } from "@earendil-works/pi-durable";
import { VaultAccess } from "./access.ts";
import { applyEdits } from "./edits.ts";
import { isConfigPath, isHidden } from "./paths.ts";

const MAX_RESULTS = 200;
const MAX_ENTRIES = 10_000;
const MAX_SEARCH_FILE = 2 * 1024 * 1024;
const MAX_LINE = 500;
const MAX_READ_FILE = 10 * 1024 * 1024;
const MAX_LINES = 2000;
const MAX_BYTES = 50 * 1024;

// pi-durable cuts a tool result at 2000 lines or 50KB. The notes at the end of these results ("Results truncated",
// "Use offset=...") must not be the part that gets cut, so these tools get a little more room.
const outputLimits = { maxLines: MAX_LINES + 100, maxBytes: 128 * 1024 };

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });
const bytes = (value: string) => new TextEncoder().encode(value).length;

/**
 * Walks the files under `start` (a folder or one file), skipping hidden entries and symlinks. Stops at 10,000 entries.
 * Uses `vault.adapter`, which lists the disk on desktop and Android alike, so it sees what the index hides.
 */
async function* walk(vault: VaultAccess, start: string, state: { truncated: boolean }): AsyncGenerator<string> {
	const adapter = vault.app.vault.adapter;
	await vault.check(start);
	const info = start ? await adapter.stat(start).catch(() => null) : { type: "folder" };
	if (!info) throw new Error(`Not found: ${start}`);
	if (info.type === "file") return yield start;
	let visited = 0;
	const folders = [start];
	for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
		const { files, folders: dirs } = await adapter.list(folder);
		const entries = [...files.map((path) => ({ path, dir: false })), ...dirs.map((path) => ({ path, dir: true }))];
		const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
		entries.sort((a, b) => (name(a.path) < name(b.path) ? -1 : 1));
		const subfolders: string[] = [];
		for (const entry of entries) {
			if (++visited > MAX_ENTRIES) return void (state.truncated = true);
			if (name(entry.path).startsWith(".") || isConfigPath(entry.path, vault.paths.configDir) || (await vault.isSymlink(entry.path))) continue;
			if (entry.dir) subfolders.push(entry.path);
			else yield entry.path;
		}
		folders.push(...subfolders.reverse());
	}
}

async function discover(vault: VaultAccess, input: string | undefined, query?: string): Promise<string> {
	const needle = query?.toLowerCase();
	const adapter = vault.app.vault.adapter;
	const results: string[] = [];
	const state = { truncated: false };
	let skipped = 0;
	scan: for await (const path of walk(vault, vault.path(input), state)) {
		if (needle === undefined) {
			results.push(path);
			if (results.length === MAX_RESULTS) {
				state.truncated = true;
				break;
			}
			continue;
		}
		if (!/\.(md|markdown|txt)$/i.test(path)) continue;
		if (((await adapter.stat(path))?.size ?? 0) > MAX_SEARCH_FILE) {
			skipped++;
			continue;
		}
		const lines = (await adapter.read(path)).split("\n");
		for (const [index, line] of lines.entries()) {
			if (!line.toLowerCase().includes(needle)) continue;
			results.push(`${path}:${index + 1}:${line.slice(0, MAX_LINE)}`);
			if (results.length === MAX_RESULTS) {
				state.truncated = true;
				break scan;
			}
		}
	}
	if (results.length === 0) results.push("No results.");
	if (skipped > 0) results.push(`Skipped ${skipped} files larger than 2 MiB.`);
	if (state.truncated) results.push("Results truncated; narrow the directory path.");
	return results.join("\n");
}

/** The lines of a file, cut to 2000 lines or 50KB, with a note that says where to continue. */
function readWindow(content: string, path: string, offset?: number, limit?: number): string {
	const lines = content.split("\n");
	if (content.endsWith("\n")) lines.pop();
	const start = Math.max(0, Math.floor(offset ?? 1) - 1);
	if (start >= lines.length && lines.length > 0) throw new Error(`Offset ${offset} is beyond the end of ${path} (${lines.length} lines).`);
	const wanted = lines.slice(start, limit === undefined ? undefined : start + Math.max(0, Math.floor(limit)));
	const shown: string[] = [];
	let size = 0;
	for (const line of wanted) {
		size += bytes(line) + 1;
		if (shown.length >= MAX_LINES || size > MAX_BYTES) break;
		shown.push(line);
	}
	if (shown.length === 0 && wanted.length > 0) return `${wanted[0]!.slice(0, MAX_BYTES)}\n\n[Line ${start + 1} is longer than 50KB; showing its first 50K characters. Use search to find text in it.]`;
	const next = start + shown.length + 1;
	const body = shown.join("\n");
	if (shown.length < wanted.length) return `${body}\n\n[Showing lines ${start + 1}-${next - 1} of ${lines.length}. Use offset=${next} to continue.]`;
	if (next <= lines.length) return `${body}\n\n[${lines.length - next + 1} more lines in file. Use offset=${next} to continue.]`;
	return body;
}

export function vaultExtension(vault: VaultAccess): Extension {
	const { app } = vault;

	const list = defineTool({
		name: "list_files",
		outputLimits,
		description: "Recursively list vault files under path (default the vault root). Paths are vault-relative. Skips hidden entries and symlinks. Returns up to 200 paths; narrow path if truncated.",
		parameters: obj({ path: opt(str({ description: "Vault folder to list, such as Daily" })) }),
		replay: "safe",
		execute: async ({ path }) => text(await discover(vault, path)),
	});

	const search = defineTool({
		name: "search",
		outputLimits,
		description: "Search literal text, ignoring case, in .md, .markdown and .txt vault files under path (default the vault root). Returns path:line:text, up to 200 matches. Skips hidden entries, symlinks and files over 2 MiB; reports skipped large files. Narrow path if truncated.",
		parameters: obj({ query: str({ description: "Nonempty literal text to find" }), path: opt(str({ description: "Vault folder to search" })) }),
		replay: "safe",
		execute: async ({ query, path }) => {
			if (query === "") throw new Error("Search query must not be empty.");
			return text(await discover(vault, path, query));
		},
	});

	const read = defineTool({
		name: "read",
		outputLimits,
		description: `Read the contents of a text file in the vault. Paths are vault-relative. Output is truncated to ${MAX_LINES} lines or ${MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete.`,
		parameters: obj({
			path: str({ description: "Vault path of the file to read, such as Daily/12-02.md" }),
			offset: opt(num({ description: "Line number to start reading from (1-indexed)" })),
			limit: opt(num({ description: "Maximum number of lines to read" })),
		}),
		replay: "safe",
		execute: async ({ path, offset, limit }) => {
			const rel = vault.file(path);
			await vault.check(rel);
			const info = await app.vault.adapter.stat(rel).catch(() => null);
			if (info?.type !== "file") throw new Error(`Could not read ${rel}: it is not a file in the vault.`);
			if (info.size > MAX_READ_FILE) throw new Error(`Could not read ${rel}: it is larger than 10 MiB.`);
			const content = await app.vault.adapter.read(rel);
			if (content.includes("\0")) throw new Error(`Could not read ${rel}: it is not a text file.`);
			return text(readWindow(content, rel, offset, limit));
		},
	});

	const write = defineTool({
		name: "write",
		description: "Write content to a vault file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent folders.",
		parameters: obj({
			path: str({ description: "Vault path of the file to write, such as Projects/Road map.md" }),
			content: str({ description: "Content to write to the file" }),
		}),
		execute: async ({ path, content }) => {
			const rel = vault.file(path);
			await vault.check(rel);
			const file = app.vault.getFileByPath(rel);
			if (file) await app.vault.modify(file, content);
			else {
				if ((await app.vault.adapter.stat(rel))?.type === "folder") throw new Error(`Could not write ${rel}: it is a folder.`);
				const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
				const hidden = isHidden(rel);
				if (parent && !(await app.vault.adapter.exists(parent))) await (hidden ? app.vault.adapter.mkdir(parent) : app.vault.createFolder(parent));
				await (hidden ? app.vault.adapter.write(rel, content) : app.vault.create(rel, content));
			}
			return text(`Successfully wrote to ${rel}`);
		},
	});

	const edit = defineTool({
		name: "edit",
		description:
			"Edit a single vault file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes. Either every edit applies or the file stays as it was.",
		parameters: obj({
			path: str({ description: "Vault path of the file to edit" }),
			edits: arr(
				obj({
					oldText: str({ description: "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call." }),
					newText: str({ description: "Replacement text for this targeted edit." }),
				}),
				{ description: "One or more targeted replacements. Each edit is matched against the original file, not incrementally." },
			),
		}),
		execute: async ({ path, edits }) => {
			const rel = vault.file(path);
			await vault.check(rel);
			if (!(await app.vault.adapter.exists(rel))) throw new Error(`Could not edit ${rel}: it does not exist. Use write to create it.`);
			const apply = (data: string) => applyEdits(data, edits, rel);
			const file = app.vault.getFileByPath(rel);
			await (file ? app.vault.process(file, apply) : app.vault.adapter.process(rel, apply));
			return text(`Successfully replaced ${edits.length} block(s) in ${rel}.`);
		},
	});

	const deleteNote = defineTool({
		name: "delete_note",
		description:
			"Move a note to the trash, following the user's Obsidian trash setting. Use it only when the user asks to delete a note. The note's attachments are left in place. Give the exact vault path from list_files or search, such as Daily/10-15.md.",
		parameters: obj({ path: str({ description: "Vault path of the note to delete" }) }),
		execute: async ({ path }) => {
			const rel = vault.file(path);
			await vault.check(rel);
			const file = app.vault.getFileByPath(rel);
			if (file?.extension.toLowerCase() !== "md") throw new Error(`Could not delete ${rel}: it is not a note in the vault.`);
			await app.fileManager.trashFile(file);
			return text(`Moved "${file.basename}" (${rel}) to the trash.`);
		},
	});

	return defineExtension({
		name: "vault",
		tools: [list, search, read, write, edit, deleteNote],
		sections: [
			// Date and time zone only, so the text changes once a day and the prompt cache holds.
			section("current-date", () => {
				const now = new Date();
				const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
				const offset = -now.getTimezoneOffset();
				const utc = `UTC${offset >= 0 ? "+" : "-"}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
				return `Current local date is ${date}. The time zone is ${Intl.DateTimeFormat().resolvedOptions().timeZone} (${utc}). Use this date for today.`;
			}),
			section(
				"vault-conventions",
				() =>
					[
						"Tool paths are vault-relative, like Daily/12-02.md. Take every path from list_files, search, read or write results; never invent one.",
						"Link notes with [[Note name]] wiki links, by file name without the extension, in notes and in your chat answers. If two notes share a name, use the path without the extension, like [[Daily/12-02]]. Link only notes that exist or that you create in the same answer.",
						"Use delete_note only when the user asks to delete a note.",
					].join("\n"),
			),
		],
	});
}
