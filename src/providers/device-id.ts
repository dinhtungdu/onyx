// Some sign-in flows (ChatGPT, Codex) send a stable ID for this installation. It is made on first use and kept in
// Obsidian's per-vault local storage, so it is per device and per vault.
import type { App } from "obsidian";

const KEY = "onyx-device-id";

export function deviceId(app: Pick<App, "loadLocalStorage" | "saveLocalStorage">): string {
	const saved = app.loadLocalStorage(KEY);
	if (typeof saved === "string" && saved) return saved;
	const id = crypto.randomUUID();
	app.saveLocalStorage(KEY, id);
	return id;
}
