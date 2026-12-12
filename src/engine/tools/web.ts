// Onyx's web tools: web_search and fetch_content (which can also clip a page into a new note). Like Markup's WebAccess, but
// the page is turned into Markdown by Obsidian's own `htmlToMarkdown` and the browser's `DOMParser`, so it needs no extra
// library and no Node. Requests use the bundle's `fetch`, which is Node on desktop and `requestUrl` on Android.
import { arr, int, obj, opt, str } from "@earendil-works/pi-schema";
import { defineExtension, defineTool, section, type Extension } from "@earendil-works/pi-durable";
import { htmlToMarkdown } from "obsidian";
import { VaultAccess } from "./access.ts";
import { isHidden } from "./paths.ts";
import { requestSignal, search, type SearchResult } from "./web-search.ts";

const MAX_URLS = 5;
const MAX_QUERIES = 4;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 30_000;
// A page text with at least this many characters is long enough to be the article, not a menu or a teaser.
const MIN_ARTICLE_CHARS = 500;
// Not a browser, and not pretending to be one or someone else's fetcher.
const USER_AGENT = "Mozilla/5.0 (compatible; Onyx/0.2; +https://github.com/dinhtungdu/onyx)";

// Same room as the vault tools: pi-durable cuts at 2000 lines or 50KB, and a cut must not eat the notes at the end.
const outputLimits = { maxLines: 2100, maxBytes: 128 * 1024 };

type Page = { url: string; title: string; content: string };

const text = (value: string) => [{ type: "text" as const, text: value }];
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function clip(value: string, limit = MAX_OUTPUT_CHARS): string {
	if (value.length <= limit) return value;
	// Drop a trailing high surrogate so the cut never splits an emoji.
	return `${value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "")}\n\n[Cut at ${limit} of ${value.length} characters. The saved note, if any, has the whole text.]`;
}

// MARK: Pages

// Things that are never the article.
const JUNK = "script, style, noscript, template, iframe, svg, canvas, nav, footer, aside, form, button, select, dialog, [hidden], [class*=dropdown]";

/** The main article of an HTML page as Markdown, with links made absolute. */
export function articleFromHtml(html: string, base: string): { title: string; markdown: string } {
	const document = new DOMParser().parseFromString(html, "text/html");
	const length = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim().length;
	// The longest article or main block, if it holds a real text; else the whole body.
	const blocks = Array.from(document.querySelectorAll("article, main, [role=main]"));
	const best = blocks.reduce<Element | undefined>((a, b) => (!a || length(b) > length(a) ? b : a), undefined);
	const root = (best && length(best) >= MIN_ARTICLE_CHARS ? best : document.body) as HTMLElement;
	root.querySelectorAll(JUNK).forEach((element) => element.remove());
	// A header inside an article holds its title; a header on the page is the site's menu.
	if (root === document.body) root.querySelectorAll("header").forEach((element) => element.remove());
	for (const [selector, attribute] of [["a[href]", "href"], ["img[src]", "src"]] as const) {
		root.querySelectorAll(selector).forEach((element) => {
			try {
				element.setAttribute(attribute, new URL(element.getAttribute(attribute)!, base).href);
			} catch {}
		});
	}
	const title = document.title.trim() || document.querySelector("h1")?.textContent?.trim() || "";
	return { title, markdown: htmlToMarkdown(root).replace(/\n{3,}/g, "\n\n").trim() };
}

export async function readPage(url: string, outer: AbortSignal | undefined): Promise<Page> {
	const parsed = new URL(url);
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Only http and https links can be fetched");
	const request = requestSignal(outer);
	try {
		const response = await fetch(url, {
			headers: { "User-Agent": USER_AGENT, Accept: "text/markdown,text/html;q=0.9,application/xhtml+xml;q=0.9,text/plain;q=0.8,*/*;q=0.5", "Accept-Language": "en-US,en;q=0.9" },
			signal: request.signal,
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}${response.statusText ? `: ${response.statusText}` : ""}`);
		const mime = (response.headers.get("content-type") ?? "").split(";", 1)[0]!.trim().toLowerCase();
		const isHtml = mime === "text/html" || mime === "application/xhtml+xml";
		const isText = mime.startsWith("text/") || mime === "application/json" || mime.endsWith("+json") || mime.endsWith("+xml") || mime === "application/xml";
		if (mime && !isHtml && !isText) throw new Error(`Unsupported content type: ${mime}`);
		const length = Number(response.headers.get("content-length"));
		if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw new Error(`Page is too large (${Math.round(length / 1024 / 1024)} MB)`);
		const body = await response.text();
		if (body.length > MAX_RESPONSE_BYTES) throw new Error("Page is too large (over 5 MB)");
		const finalUrl = new URL(response.url || url).href;
		if (!isHtml) {
			const heading = body.match(/^#{1,2}\s+(.+)/m)?.[1]?.replace(/\*+/g, "").trim();
			return { url: finalUrl, title: heading || parsed.pathname.split("/").pop() || url, content: body };
		}
		if (/<title>\s*Just a moment\.\.\.\s*<\/title>/i.test(body) && body.includes("/cdn-cgi/challenge-platform/")) throw new Error("Blocked by a Cloudflare challenge page");
		const { title, markdown } = articleFromHtml(body, finalUrl);
		if (!markdown) throw new Error("Could not read the page. It may load its content with JavaScript.");
		return { url: finalUrl, title, content: /^#\s/.test(markdown) || !title ? markdown : `# ${title}\n\n${markdown}` };
	} finally {
		request.done();
	}
}

/** The note a clip becomes: the title and source as properties, then the page. */
function clipNote(page: Page): string {
	return `---\ntitle: ${JSON.stringify(page.title || page.url)}\nsource: ${JSON.stringify(page.url)}\n---\n\n${page.content.trim()}\n`;
}

// MARK: Tools

export function webExtension(vault: VaultAccess): Extension {
	const { app } = vault;

	/**
	 * Saves a clip as a new note. Never replaces a file. Running again with the same text succeeds, because the chat can run
	 * this call again after a restart.
	 */
	async function saveNote(path: string, content: string): Promise<string> {
		const rel = vault.file(/\.md$/i.test(path) ? path : `${path}.md`);
		await vault.check(rel);
		const adapter = app.vault.adapter;
		if (await adapter.exists(rel)) {
			if ((await adapter.stat(rel))?.type === "file" && (await adapter.read(rel)) === content) return rel;
			throw new Error(`${rel} already exists, and save_as never replaces a file. Choose a new file name.`);
		}
		const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
		const hidden = isHidden(rel);
		if (parent && !(await adapter.exists(parent))) await (hidden ? adapter.mkdir(parent) : app.vault.createFolder(parent));
		await (hidden ? adapter.write(rel, content) : app.vault.create(rel, content));
		return rel;
	}

	const webSearch = defineTool({
		name: "web_search",
		outputLimits,
		description: "Search the web. Returns titles, links and short snippets. Use fetch_content to read a result in full. Prefer 2 to 4 varied queries.",
		parameters: obj({
			queries: arr(str(), { description: "Search queries, run at the same time" }),
			numResults: opt(int({ minimum: 1, maximum: 10, description: "Results per query. Default 5" })),
		}),
		replay: "safe",
		async execute({ queries: asked, numResults }, _api, context) {
			const queries = asked.map((query) => query.trim()).filter(Boolean).slice(0, MAX_QUERIES);
			if (queries.length === 0) return { output: text("Give at least one search query."), isError: true };
			const count = numResults ?? 5;
			const outcomes = await Promise.all(
				queries.map((query) =>
					search(query, count, context.abortSignal).then(
						(found) => ({ query, ...found, error: null as string | null }),
						(error) => ({ query, provider: "", results: [] as SearchResult[], error: message(error) }),
					),
				),
			);
			const output = outcomes
				.map(({ query, provider, results, error }) => {
					if (error) return `## ${query}\n\nSearch failed. ${error}`;
					if (results.length === 0) return `## ${query}\n\nNo results.`;
					return `## ${query} (${provider})\n\n${results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`).join("\n\n")}`;
				})
				.join("\n\n");
			return { output: text(clip(output)), ...(outcomes.every((outcome) => outcome.error) ? { isError: true } : {}) };
		},
	});

	const fetchContent = defineTool({
		name: "fetch_content",
		outputLimits,
		description:
			"Read web pages as Markdown: articles, docs and plain text. Give the links the user shared or ones from web_search. It cannot run JavaScript or sign in, so some pages come back empty or blocked. To clip a link into a note, pass save_as: the full text goes straight into a new note, with the title and source as properties. Then edit the note to add a summary instead of writing the text again.",
		parameters: obj({
			urls: arr(str(), { description: `Links to read, at most ${MAX_URLS}` }),
			save_as: opt(str({ description: "Vault path of a new note to save the full text in, such as Clippings/Article title.md. Only with one link. It never replaces an existing file" })),
		}),
		replay: "safe",
		async execute({ urls: asked, save_as }, _api, context) {
			const all = [...new Set(asked.map((url) => url.trim()).filter(Boolean))];
			const urls = all.slice(0, MAX_URLS);
			if (urls.length === 0) return { output: text("Give at least one link."), isError: true };
			const saveAs = save_as?.trim();
			if (saveAs && urls.length > 1) return { output: text("save_as takes one link. Save each link in its own call."), isError: true };
			const pages = await Promise.all(
				urls.map((url) =>
					readPage(url, context.abortSignal).then(
						(page) => ({ ...page, error: null as string | null }),
						(error) => ({ url, title: "", content: "", error: message(error) }),
					),
				),
			);
			// The links share the output, so five long pages cannot add up to more than one.
			const output = pages
				.map(({ url, title, content, error }) => (error ? `# ${url}\n\nCould not read this link. ${error}` : `# ${title || url}\n${url}\n\n${clip(content, Math.floor(MAX_OUTPUT_CHARS / pages.length))}`))
				.join("\n\n---\n\n");
			const skipped = all.length > urls.length ? `\n\nRead only the first ${MAX_URLS} links.` : "";
			if (saveAs && !pages[0]!.error) {
				try {
					const path = await saveNote(saveAs, clipNote(pages[0]!));
					return { output: text(`${output}\n\nSaved the full text to ${path}, with the title and source as properties. Edit that note to add a summary; do not write the text again. Link it with [[${path.replace(/\.md$/i, "")}]].`) };
				} catch (error) {
					return { output: text(`${output}\n\nCould not save to ${saveAs}. ${message(error)}`), isError: true };
				}
			}
			return { output: text(output + skipped), ...(pages.every((page) => page.error) ? { isError: true } : {}) };
		},
	});

	return defineExtension({
		name: "web",
		tools: [webSearch, fetchContent],
		sections: [section("web-conventions", () => "To clip a web page into a note, call fetch_content with save_as, then link the saved note with a [[wiki link]]. Do not write the page text again yourself.")],
	});
}
