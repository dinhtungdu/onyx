// The pi-durable extensions Alfred runs with: tools, prompt sections and hooks. They need Obsidian's `App`, so this is
// a function of the app. Tests add more at runtime with `alfred.registry.install(...)`.
import type { Extension } from "@earendil-works/pi-durable";
import type { App } from "obsidian";
import { VaultAccess } from "./tools/access.ts";
import { skillsExtension } from "./tools/skills.ts";
import { vaultExtension } from "./tools/vault.ts";

export function createExtensions(app: App): Extension[] {
	const vault = new VaultAccess(app);
	return [vaultExtension(vault), skillsExtension(vault)];
}
