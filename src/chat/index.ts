// Registers the Onyx view, its ribbon icon and its command. `main.ts` calls `registerChat` once.
import { Platform, type App } from "obsidian";
import type OnyxPlugin from "../main.ts";
import { OnyxView, VIEW_TYPE } from "./view.ts";

export function registerChat(plugin: OnyxPlugin) {
	plugin.registerView(VIEW_TYPE, (leaf) => new OnyxView(leaf, plugin));
	const open = () => void openOnyx(plugin.app);
	plugin.addRibbonIcon("bot", "Open Onyx", open);
	plugin.addCommand({ id: "open-onyx", name: "Open Onyx", callback: open });
}

/** One Onyx view per workspace: show the open one, or open it in the right sidebar. */
export async function openOnyx(app: App) {
	const { workspace } = app;
	let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
	if (!leaf) {
		leaf = workspace.getRightLeaf(false);
		await leaf?.setViewState({ type: VIEW_TYPE, active: true });
	}
	if (!leaf) return;
	await workspace.revealLeaf(leaf);
	// On a phone, focusing would raise the keyboard over the chat before the user asked to type.
	if (leaf.view instanceof OnyxView && !Platform.isMobile) leaf.view.focusComposer();
}
