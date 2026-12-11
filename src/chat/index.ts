// Registers the Alfred view, its ribbon icon and its command. `main.ts` calls `registerChat` once.
import { Platform, type App } from "obsidian";
import type OnyxPlugin from "../main.ts";
import { AlfredView, VIEW_TYPE } from "./view.ts";

export function registerChat(plugin: OnyxPlugin) {
	plugin.registerView(VIEW_TYPE, (leaf) => new AlfredView(leaf, plugin));
	const open = () => void openAlfred(plugin.app);
	plugin.addRibbonIcon("bot", "Ask Alfred", open);
	plugin.addCommand({ id: "ask-alfred", name: "Ask Alfred", callback: open });
}

/** One Alfred view per workspace: show the open one, or open it in the right sidebar. */
export async function openAlfred(app: App) {
	const { workspace } = app;
	let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
	if (!leaf) {
		leaf = workspace.getRightLeaf(false);
		await leaf?.setViewState({ type: VIEW_TYPE, active: true });
	}
	if (!leaf) return;
	await workspace.revealLeaf(leaf);
	// On a phone, focusing would raise the keyboard over the chat before the user asked to type.
	if (leaf.view instanceof AlfredView && !Platform.isMobile) leaf.view.focusComposer();
}
