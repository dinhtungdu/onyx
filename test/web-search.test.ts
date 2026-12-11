// Exa's reply is the one part of web search that plain Node can test: the other provider needs a DOM (see e2e/09-web.mjs).
import { expect, test } from "vitest";
import { parseExa } from "../src/engine/tools/web-search.ts";

// A real reply from https://mcp.exa.ai/mcp?tools=web_search_exa, shortened.
const payload = [
	"Title: htmlToMarkdown - Developer Documentation",
	"URL: https://docs.obsidian.md/Reference/TypeScript+API/htmlToMarkdown",
	"Published: N/A",
	"Author: N/A",
	"Highlights:",
	"htmlToMarkdown() function\n\nConverts HTML to a Markdown string.",
	"",
	"---",
	"",
	"Title: obsidian.d.ts",
	"URL: https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts",
	"Highlights:",
	"export function htmlToMarkdown(html: string): string;",
].join("\n");
const reply = { result: { content: [{ type: "text", text: payload }], _meta: { searchTime: 91.4 } }, jsonrpc: "2.0", id: 1 };
const sse = `event: message\ndata: ${JSON.stringify(reply)}\n\n`;

test("exa: reads the results out of a server-sent-events reply", () => {
	const results = parseExa(sse, 5);
	expect(results.map((r) => r.url)).toEqual(["https://docs.obsidian.md/Reference/TypeScript+API/htmlToMarkdown", "https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts"]);
	expect(results[0]).toMatchObject({ title: "htmlToMarkdown - Developer Documentation", snippet: "htmlToMarkdown() function Converts HTML to a Markdown string." });
	expect(results[1]!.snippet).toBe("export function htmlToMarkdown(html: string): string;");
});

test("exa: a plain JSON reply works, and the count cuts the list", () => {
	expect(parseExa(JSON.stringify(reply), 1)).toHaveLength(1);
});

test("exa: a rate limit, an error and an empty answer each say what happened", () => {
	const wrap = (result: object) => JSON.stringify({ result });
	expect(() => parseExa(wrap({ content: [], _meta: { "ai.exa/rateLimited": true } }), 5)).toThrow(/rate limit/);
	expect(() => parseExa(JSON.stringify({ error: { message: "bad" } }), 5)).toThrow(/Exa error: bad/);
	expect(() => parseExa(wrap({ isError: true, content: [{ type: "text", text: "boom" }] }), 5)).toThrow(/boom/);
	expect(() => parseExa(wrap({ content: [{ type: "text", text: "nothing here" }] }), 5)).toThrow(/no results/);
	expect(() => parseExa("not json", 5)).toThrow(/empty response/);
});
