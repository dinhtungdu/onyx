// The deep_research tool wired to Onyx: the keyless search and page reader of the web tools, and the vault for the
// "never replace a note" check. The saving itself is done by the vault extension's write tool.
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import type { App } from "obsidian";
import { createDeepResearchTool, FOLDER } from "./deep-research.ts";
import { search } from "./web-search.ts";
import { readPage } from "./web.ts";

declare const __ONYX_TEST__: boolean;

/**
 * Test builds only: the e2e scenario answers searches itself (`window.__onyxResearch.search`), so it needs no internet.
 * It lives on `window` so it survives a plugin reload. A release build drops this branch.
 */
const searchWeb: typeof search = (query, count, signal) =>
	((__ONYX_TEST__ && (window as unknown as { __onyxResearch?: { search: typeof search } }).__onyxResearch?.search) || search)(query, count, signal);

export function researchExtension(app: App): Extension {
	return defineExtension({
		name: "research",
		tools: [createDeepResearchTool(searchWeb, readPage, (path) => app.vault.adapter.exists(path))],
		sections: [section("research-conventions", () => `A message that starts with "Deep research:" asks for the deep_research tool. It saves a cited report in ${FOLDER}/. Link the saved note with its [[wiki link]] and do not repeat the report.`)],
	});
}
