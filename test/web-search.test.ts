// The two search providers' replies, parsed offline. e2e/09-web.mjs also calls both live.
import { expect, test } from "vitest";
import { parseDuckDuckGo, parseExa } from "../src/engine/tools/web-search.ts";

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

// DuckDuckGo's HTML page, trimmed to its layout: an ad, two results that link through the redirect, one with entities and
// markup in the title, and a result whose address is not http. (Written by hand from the live layout: from this runner the
// live page is often a bot check, so a real results page could not be recorded.)
const duck = `<html><body><div id="links" class="results">
<div class="result results_links results_links_deep result--ad">
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fads.example%2Fbuy">Buy things</a>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fads.example%2Fbuy">An ad</a>
</div>
<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fobsidian.md%2Fhelp%2Fsyntax%3Fa%3D1%26b%3D2&amp;rut=abc123">Basic <b>formatting</b> syntax &amp; more - Obsidian&#x27;s Help</a></h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fobsidian.md%2Fhelp%2Fsyntax">Learn how to apply <b>basic</b> formatting
    to your notes.</a>
</div>
<div class="result results_links results_links_deep web-result ">
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=javascript%3Aalert(1)">Not a web link</a>
</div>
<div class="result results_links results_links_deep web-result ">
  <a class="result__a" rel="nofollow" href="https://docs.obsidian.md/Home">Obsidian Developer Docs</a>
</div>
</div></body></html>`;

test("duckduckgo: skips ads and non-web links, follows the redirect, strips markup and decodes entities", () => {
	const results = parseDuckDuckGo(duck, "https://html.duckduckgo.com/html/?q=obsidian", 10);
	expect(results).toEqual([
		{ title: "Basic formatting syntax & more - Obsidian's Help", url: "https://obsidian.md/help/syntax?a=1&b=2", snippet: "Learn how to apply basic formatting to your notes." },
		{ title: "Obsidian Developer Docs", url: "https://docs.obsidian.md/Home", snippet: "" },
	]);
	expect(parseDuckDuckGo(duck, "https://html.duckduckgo.com/html/", 1)).toHaveLength(1);
});

test("duckduckgo: a bot check page, a page with nothing readable and a no-results page each say so", () => {
	// From the real bot-check page DuckDuckGo sent this runner (HTTP 202).
	const botCheck = `<div class="anomaly-modal__mask"></div><div class="anomaly-modal__modal  is-ie"><div class="anomaly-modal__box"><span class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</span></div></div>`;
	expect(() => parseDuckDuckGo(botCheck, "https://html.duckduckgo.com/html/", 5)).toThrow("DuckDuckGo asked for a bot check");
	expect(() => parseDuckDuckGo("<html><body>hello</body></html>", "https://html.duckduckgo.com/html/", 5)).toThrow(/no readable results/);
	expect(parseDuckDuckGo('<div class="no-results">No results.</div>', "https://html.duckduckgo.com/html/", 5)).toEqual([]);
});
