// The pi-durable extensions Onyx runs with: tools, prompt sections and hooks. They need Obsidian's `App`, so this is
// a function of the app. Tests add more at runtime with `chat.registry.install(...)`.
import type { Extension } from "@earendil-works/pi-durable";
import type { App } from "obsidian";
import { VaultAccess } from "./tools/access.ts";
import { obsidianExtension } from "./tools/obsidian.ts";
import { researchExtension } from "./tools/research.ts";
import { skillsExtension } from "./tools/skills.ts";
import { vaultExtension } from "./tools/vault.ts";
import { webExtension } from "./tools/web.ts";

export function createExtensions(app: App): Extension[] {
	const vault = new VaultAccess(app);
	return [vaultExtension(vault), skillsExtension(vault), webExtension(vault), obsidianExtension(vault), researchExtension(app)];
}
