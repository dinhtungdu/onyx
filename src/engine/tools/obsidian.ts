// Onyx's tools for Obsidian itself, beyond reading and writing text: move_note, open_note, note_info, find_by_tag and
// the two command tools. Obsidian APIs only, no Node, so they work on Android.
import { getAllTags, getLinkpath, stringifyYaml, type CachedMetadata, type TFile } from "obsidian";
import { obj, opt, num, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import { VaultAccess } from "./access.ts";
import { isHidden } from "./paths.ts";
import { normalizeTag, tagMatches } from "./tags.ts";

const MAX_LIST = 200;
const MAX_COMMANDS = 100;
/** Onyx's own commands. They are not for the model. `onyx-agent` is the plugin id in manifest.json. */
const OWN_COMMANDS = "onyx-agent:";

/** Obsidian's command registry. It is not in the public typings. */
interface Commands {
	listCommands(): { id: string; name: string }[];
	executeCommandById(id: string): boolean;
}
// Like vault.ts: leave room for the "more not shown" notes at the end of a result.
const outputLimits = { maxLines: 2100, maxBytes: 128 * 1024 };

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

/** A titled list, cut at 200 items with a note that says how many were left out. Empty lists give no section. */
function section(title: string, items: string[]): string[] {
	if (items.length === 0) return [];
	const shown = items.slice(0, MAX_LIST);
	return ["", `${title} (${items.length}):`, ...shown, ...(items.length > MAX_LIST ? [`... ${items.length - MAX_LIST} more not shown`] : [])];
}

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

	/** The note's tags with their "#", in the case first written, each once. */
	const tagsOf = (cache: CachedMetadata | null): string[] => {
		const seen = new Map<string, string>();
		for (const tag of (cache && getAllTags(cache)) || []) if (!seen.has(normalizeTag(tag))) seen.set(normalizeTag(tag), tag);
		return [...seen.values()];
	};

	/** Where a link in `file` points: the target's path, or the link text marked unresolved. */
	const target = (link: string, file: TFile) => {
		const found = app.metadataCache.getFirstLinkpathDest(getLinkpath(link), file.path);
		return found ? found.path : `${getLinkpath(link)} (unresolved)`;
	};

	const noteInfo = defineTool({
		name: "note_info",
		outputLimits,
		description:
			"Show what Obsidian knows about one note: its frontmatter properties, tags, headings, outgoing links (unresolved ones are marked), embeds, and the notes that link to it (backlinks, with counts). Use it for questions about tags, links, backlinks or structure, or to find related notes without reading everything. Each list shows up to 200 items. It does not return the note's text; use read for that.",
		parameters: obj({ path: str({ description: "Vault path of the note, such as Daily/12-02.md" }) }),
		replay: "safe",
		execute: async ({ path }) => {
			const rel = vault.file(path);
			const file = app.vault.getFileByPath(rel);
			if (file?.extension.toLowerCase() !== "md") throw new Error(`Could not read ${rel}: it is not a note in the vault. Use list_files or search to find the exact path.`);
			const cache = app.metadataCache.getFileCache(file);
			if (!cache) throw new Error(`Obsidian has not indexed ${rel} yet. Try again in a moment.`);
			const { position: _position, ...properties } = cache.frontmatter ?? {};
			const unique = (items: string[]) => [...new Set(items)];
			const links = unique([...(cache.links ?? []), ...(cache.frontmatterLinks ?? [])].map((link) => target(link.link, file)));
			const embeds = unique((cache.embeds ?? []).map((embed) => target(embed.link, file)));
			const backlinks = Object.entries(app.metadataCache.resolvedLinks)
				.filter(([source, targets]) => source !== rel && targets[rel])
				.map(([source, targets]) => `${source} (${targets[rel]})`)
				.sort();
			const names = [file.basename.toLowerCase(), rel.replace(/\.md$/i, "").toLowerCase()];
			const dangling = Object.entries(app.metadataCache.unresolvedLinks)
				.flatMap(([source, targets]) => Object.entries(targets).filter(([name]) => names.includes(name.toLowerCase())).map(([name, count]) => `${source} (${count}, as [[${name}]])`))
				.sort();
			return text(
				[
					rel,
					...(Object.keys(properties).length ? ["", "Frontmatter:", stringifyYaml(properties).trimEnd()] : []),
					...section("Tags", tagsOf(cache)),
					...section("Headings", (cache.headings ?? []).map((heading) => `${"#".repeat(heading.level)} ${heading.heading}`)),
					...section("Links", links),
					...section("Embeds", embeds),
					...section("Backlinks", backlinks),
					...section("Unresolved links that use this note's name (not counted as backlinks)", dangling),
				].join("\n"),
			);
		},
	});

	const findByTag = defineTool({
		name: "find_by_tag",
		outputLimits,
		description:
			"Find notes by tag, from Obsidian's index. Matching ignores case and includes nested tags: #project also finds #project/onyx. Tags in frontmatter and in the text both count. Give a tag to list the notes that carry it. Leave tag out to list every tag in the vault with the number of notes that use it. Optional path limits the search to a folder. Returns up to 200 lines.",
		parameters: obj({
			tag: opt(str({ description: "Tag to find, with or without the #, such as project or #project/onyx. Leave out to list all tags." })),
			path: opt(str({ description: "Vault folder to search in, such as Projects" })),
		}),
		replay: "safe",
		execute: async ({ tag, path }) => {
			const folder = vault.path(path);
			const files = app.vault.getMarkdownFiles().filter((file) => !folder || file.path.startsWith(`${folder}/`));
			const wanted = tag === undefined || normalizeTag(tag) === "" ? undefined : tag;
			const lines: string[] = [];
			if (wanted) {
				for (const file of files) {
					const matching = tagsOf(app.metadataCache.getFileCache(file)).filter((have) => tagMatches(have, wanted));
					if (matching.length) lines.push(`${file.path} (${matching.join(", ")})`);
				}
				lines.sort();
			} else {
				const counts = new Map<string, { tag: string; notes: number }>();
				for (const file of files) {
					for (const have of tagsOf(app.metadataCache.getFileCache(file))) {
						const entry = counts.get(normalizeTag(have)) ?? { tag: have, notes: 0 };
						counts.set(normalizeTag(have), { ...entry, notes: entry.notes + 1 });
					}
				}
				lines.push(...[...counts.values()].sort((a, b) => b.notes - a.notes || (a.tag.toLowerCase() < b.tag.toLowerCase() ? -1 : 1)).map((entry) => `${entry.tag} (${entry.notes})`));
			}
			if (lines.length === 0) return text(wanted ? `No notes carry ${wanted}. Leave tag out to see all tags.` : "No tags in the vault.");
			return text([...lines.slice(0, MAX_LIST), ...(lines.length > MAX_LIST ? [`Results truncated: ${lines.length - MAX_LIST} more. Narrow it with path or a longer tag.`] : [])].join("\n"));
		},
	});

	const commands = () => (app as unknown as { commands: Commands }).commands;
	const available = () => commands().listCommands().filter((command) => !command.id.startsWith(OWN_COMMANDS));

	const listCommands = defineTool({
		name: "list_commands",
		description: `List Obsidian commands, the actions in the command palette, as "id: name". Filter them with a query that matches the id or the name, ignoring case. Shows up to ${MAX_COMMANDS}. Use it to find the exact id before run_command.`,
		parameters: obj({ query: opt(str({ description: "Text to look for in the command id or name, such as daily or toggle" })) }),
		replay: "safe",
		execute: async ({ query }) => {
			const needle = query?.trim().toLowerCase() ?? "";
			const found = available().filter((command) => `${command.id} ${command.name}`.toLowerCase().includes(needle));
			if (found.length === 0) return text("No commands match. Try a shorter query.");
			const lines = found.slice(0, MAX_COMMANDS).map((command) => `${command.id}: ${command.name}`);
			if (found.length > MAX_COMMANDS) lines.push(`Results truncated: ${found.length - MAX_COMMANDS} more. Use a longer query.`);
			return text(lines.join("\n"));
		},
	});

	const runCommand = defineTool({
		name: "run_command",
		description:
			"Run one Obsidian command by id, as if the user chose it in the command palette. Use it only when the user asks for that action. Find the exact id with list_commands first; never guess one. Never run a command that deletes, resets or uninstalls anything, or turns off safeguards, unless the user named that exact action. Many commands act on the open note or the active pane and fail when there is none. Returns whether Obsidian ran it.",
		parameters: obj({ id: str({ description: "Exact command id from list_commands, such as app:toggle-left-sidebar" }) }),
		execute: async ({ id }) => {
			const command = available().find((candidate) => candidate.id === id);
			if (!command) throw new Error(`Unknown command id: ${id}. Use list_commands to find the exact id.`);
			if (!commands().executeCommandById(id)) throw new Error(`Obsidian did not run "${command.name}" (${id}). It may need something that is not open, such as a note.`);
			return text(`Ran "${command.name}" (${id}).`);
		},
	});

	return defineExtension({ name: "obsidian", tools: [moveNote, openNote, noteInfo, findByTag, listCommands, runCommand] });
}
