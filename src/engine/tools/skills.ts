// Vault skills: `.agents/skills/**/SKILL.md` and `.pi/skills/**/SKILL.md`. A `skills` section lists them, `load_skill`
// keeps one active, and a `loaded-skills` section repeats the loaded ones in every request. Loaded skills live in a
// conversation document, not in messages, so they survive reloads and compaction. Obsidian's index skips dot-folders,
// so the files are read through `vault.adapter`.
import { defineDoc, defineExtension, defineTool, section, type Extension } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { VaultAccess } from "./access.ts";

const FOLDERS = [".agents/skills", ".pi/skills"];
const MAX_SKILL_BYTES = 256 * 1024;

export interface Skill {
	name: string;
	description: string;
	path: string;
}

type LoadedSkills = { skills: Record<string, { path: string; instructions: string }> };
const LoadedSkillsDoc = defineDoc<LoadedSkills>({
	kind: "onyx.loaded-skills",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ skills: {} }),
	checkpointWhen: () => false,
});

const byteLength = (value: string) => new TextEncoder().encode(value).length;
const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

function scalar(value: string): string {
	const v = value.trim();
	const quote = v[0];
	return (quote === '"' || quote === "'") && v.length > 1 && v.endsWith(quote) ? v.slice(1, -1) : v;
}

/** Reads `name` and `description` from the front matter. Returns nothing when the rules are not met. */
export function parseSkill(text: string): { name: string; description: string } | undefined {
	const lines = text.slice(0, 16_384).split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return;
	const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
	if (end < 0) return;
	let name: string | undefined;
	let description: string | undefined;
	for (let i = 1; i < end; i++) {
		const line = lines[i]!;
		if (line.startsWith("name:")) name = scalar(line.slice(5));
		if (!line.startsWith("description:")) continue;
		const value = scalar(line.slice(12));
		if (![">", ">-", ">+", "|", "|-", "|+"].includes(value)) {
			description = value;
			continue;
		}
		const block: string[] = [];
		for (let j = i + 1; j < end; j++) {
			const next = lines[j]!;
			if (next !== "" && next[0] !== " " && next[0] !== "\t") break;
			block.push(next.trim());
		}
		description = block.filter(Boolean).join(" ");
	}
	if (!name || !description || description.length > 1024 || name.length > 64) return;
	if (!/^[a-z0-9-]+$/.test(name) || name.includes("--") || name.endsWith("-")) return;
	return { name, description };
}

async function skillFiles(vault: VaultAccess, folder: string): Promise<string[]> {
	const adapter = vault.app.vault.adapter;
	if (!(await adapter.exists(folder))) return [];
	const { files, folders } = await adapter.list(folder);
	const found = files.filter((file) => file.endsWith("/SKILL.md"));
	for (const sub of folders) found.push(...(await skillFiles(vault, sub)));
	return found;
}

/** Skills sorted by path. A skill that is a symlink out of the vault is dropped; the first of two with one name wins. */
export async function discoverSkills(vault: VaultAccess): Promise<Skill[]> {
	const paths = (await Promise.all(FOLDERS.map((folder) => skillFiles(vault, folder)))).flat().sort();
	const seen = new Set<string>();
	const skills: Skill[] = [];
	for (const path of paths) {
		try {
			await vault.check(path);
			const meta = parseSkill(await vault.app.vault.adapter.read(path));
			if (!meta || seen.has(meta.name)) continue;
			seen.add(meta.name);
			skills.push({ ...meta, path });
		} catch {
			// An unreadable skill is left out of the catalog.
		}
	}
	return skills;
}

export function skillsExtension(vault: VaultAccess): Extension {
	const loadSkill = defineTool({
		name: "load_skill",
		description:
			"Load a discovered vault skill by name. Its full instructions remain active across turns, restarts and compaction until chat history is cleared. Already loaded skills are reused without rereading their files.",
		parameters: obj({ name: str({ description: "Skill name from the available skills catalog" }) }),
		replay: "safe",
		execute: async ({ name }, api, ctx) => {
			const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });
			const loaded = await api.snapshot(LoadedSkillsDoc, api.conversationId, ctx);
			if (loaded && Object.hasOwn(loaded.skills, name)) return text(`Skill ${name} is already active.`);
			const skill = (await discoverSkills(vault)).find((s) => s.name === name);
			if (!skill) throw new Error(`Unknown vault skill: ${name}. Choose a name from the available skills catalog.`);
			const instructions = await vault.app.vault.adapter.read(skill.path);
			if (byteLength(instructions) > MAX_SKILL_BYTES) throw new Error(`Skill ${name} is larger than 256 KiB; it was not loaded.`);
			await api.commit(async (tx) => {
				(await tx.doc(LoadedSkillsDoc, api.conversationId)).skills[name] = { path: skill.path, instructions };
			}, ctx);
			return text(`Loaded skill ${name}. Follow its instructions in loaded-skills.`);
		},
	});

	return defineExtension({
		name: "vault-skills",
		tools: [loadSkill],
		sections: [
			section("skills", async () => {
				const skills = await discoverSkills(vault);
				if (skills.length === 0) return undefined;
				const lines = skills.map((s) => `- ${s.name}: ${s.description} (${s.path})`);
				return `Available vault skills:\n${lines.join("\n")}\nUse load_skill(name) to load a matching skill before first use. Skills in loaded-skills are already active: follow them without calling load_skill or reading their SKILL.md again. Resolve supporting files relative to the skill's base directory.`;
			}),
			section("loaded-skills", async (input, ctx) => {
				const loaded = (await input.read.snapshot(LoadedSkillsDoc, input.conversationId, ctx))?.skills ?? {};
				const names = Object.keys(loaded).sort();
				if (names.length === 0) return undefined;
				return names.map((name) => `# ${name}\nBase directory: ${dirOf(loaded[name]!.path)}\n${loaded[name]!.instructions}`).join("\n\n");
			}),
		],
	});
}
