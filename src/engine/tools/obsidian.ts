// Onyx's tools for Obsidian itself, beyond reading and writing text: move_note and open_note. Obsidian APIs only, no
// Node, so they work on Android.
import { obj, opt, num, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import { VaultAccess } from "./access.ts";
import { isHidden } from "./paths.ts";

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

export function obsidianExtension(vault: VaultAccess): Extension {
	const { app } = vault;

	/** A file the tools may touch: not hidden, not in the config folder, and inside the vault. */
	const visibleFile = async (input: string) => {
		const rel = vault.file(input);
		if (isHidden(rel)) throw new Error(`${rel} is hidden. Obsidian does not index hidden files and folders, and Onyx does not move or open them.`);
		await vault.check(rel);
		return rel;
	};

	const moveNote = defineTool({
		name: "move_note",
		description:
			"Rename a note or file, or move it to another folder, with Obsidian's own rename. Links to it in other notes are updated as the user's Obsidian setting 'Automatically update internal links' says; if it is off, Obsidian asks the user, so this can wait for their answer. Use it only when the user asks to rename or move a note. It creates missing folders and never overwrites: it fails when `to` already exists. `from` and `to` are exact vault paths, such as Inbox/Idea.md and Projects/Idea.md. When `to` has no extension, the old extension is kept. It moves one file, not a folder.",
		parameters: obj({
			from: str({ description: "Vault path of the note or file to move, from list_files or search" }),
			to: str({ description: "New vault path, such as Projects/Idea.md. Include the file name." }),
		}),
		execute: async ({ from, to }) => {
			const source = await visibleFile(from);
			const file = app.vault.getFileByPath(source);
			if (!file) throw new Error(`Could not move ${source}: it is not a file in the vault. Use list_files or search to find the exact path.`);
			let target = await visibleFile(to);
			if (!/\.[^/.]+$/.test(target)) target += `.${file.extension}`;
			if (target === source) throw new Error(`${source} is already at that path.`);
			if (await app.vault.adapter.exists(target)) throw new Error(`Could not move to ${target}: something is already there. Pick another path; Onyx does not overwrite.`);
			const parent = target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : "";
			if (parent && !(await app.vault.adapter.exists(parent))) await app.vault.createFolder(parent);
			const linking = Object.values(app.metadataCache.resolvedLinks).filter((links) => links[source]).length;
			await app.fileManager.renameFile(file, target);
			const note = linking === 0 ? "No notes linked to it." : `${linking} note(s) linked to it. Obsidian updated their links as the user's settings say.`;
			return text(`Moved ${source} to ${target}. ${note}`);
		},
	});

	const openNote = defineTool({
		name: "open_note",
		description:
			"Open a note in Obsidian's main area so the user sees it, optionally scrolled to a line. Use it only when the user asks to open or show a note. It opens the note without taking focus from the chat, so Onyx stays open and ready; on a phone the note shows when the user closes the chat drawer. To read a note yourself, use read instead. Give the exact vault path.",
		parameters: obj({
			path: str({ description: "Vault path of the note to open, such as Daily/12-02.md" }),
			line: opt(num({ description: "Line number to scroll to (1-indexed)" })),
		}),
		execute: async ({ path, line }) => {
			const rel = await visibleFile(path);
			const file = app.vault.getFileByPath(rel);
			if (!file) throw new Error(`Could not open ${rel}: it is not a file in the vault. Use list_files or search to find the exact path.`);
			const target = line === undefined ? undefined : Math.max(1, Math.floor(line));
			// `active: false` leaves the chat focused. Activating a main-area leaf closes the phone drawer Onyx lives in.
			await app.workspace.getLeaf(false).openFile(file, { active: false, ...(target ? { eState: { line: target - 1 } } : {}) });
			return text(`Opened ${rel}${target ? ` at line ${target}` : ""}.`);
		},
	});

	return defineExtension({ name: "obsidian", tools: [moveNote, openNote] });
}
