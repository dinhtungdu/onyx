// The deep_research tool wired to Onyx: the keyless search and page reader of the web tools, and the vault for the
// "never replace a note" check. The saving itself is done by the vault extension's write tool.
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import type { App } from "obsidian";
import { createDeepResearchTool, FOLDER } from "./deep-research.ts";
import { search } from "./web-search.ts";
import { readPage } from "./web.ts";

export function researchExtension(app: App, searchWeb: typeof search = search, read: typeof readPage = readPage): Extension {
	return defineExtension({
		name: "research",
		tools: [createDeepResearchTool(searchWeb, read, (path) => app.vault.adapter.exists(path))],
		sections: [section("research-conventions", () => `A message that starts with "Deep research:" asks for the deep_research tool. It saves a cited report in ${FOLDER}/. Link the saved note with its [[wiki link]] and do not repeat the report.`)],
	});
}
