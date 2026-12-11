// The one place that decides which platform Onyx runs on. Android (and the e2e mobile mode, which runs desktop Obsidian
// with `app.emulateMobile(true)`) takes the mobile path: no Node, no Electron, requests through `requestUrl`.
import { Platform } from "obsidian";

export function isMobile(): boolean {
	return Platform.isMobile;
}
