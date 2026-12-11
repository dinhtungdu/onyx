// Web search for Onyx, without a key. First Exa's free MCP endpoint, then DuckDuckGo's HTML page if Exa fails. Both go
// through the bundle's `fetch` (Node on desktop, `requestUrl` on Android), so there is no CORS and no Node here. Copied
// from Markup's WebAccess, which took it from pi-web-access (MIT).
export type SearchResult = { title: string; url: string; snippet: string };

export const REQUEST_TIMEOUT_MS = 30_000;

/** A signal that fires after 30 seconds or when `signal` fires. (`AbortSignal.any` is too new for older Android WebViews.) */
export function requestSignal(signal: AbortSignal | undefined): { signal: AbortSignal; done: () => void } {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds`)), REQUEST_TIMEOUT_MS);
	const onAbort = () => controller.abort(signal?.reason);
	if (signal?.aborted) onAbort();
	else signal?.addEventListener("abort", onAbort, { once: true });
	return {
		signal: controller.signal,
		done: () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		},
	};
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Reads the text of an Exa reply: the JSON-RPC answer, plain or inside a server-sent `data:` line. */
export function parseExa(body: string, count: number): SearchResult[] {
	type Reply = { result?: { isError?: boolean; _meta?: Record<string, unknown>; content?: { type: string; text?: string }[] }; error?: { message?: string } };
	const candidates = [...body.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()), body];
	let reply: Reply | undefined;
	for (const candidate of candidates) {
		try {
			const parsed = JSON.parse(candidate) as Reply;
			if (parsed?.result || parsed?.error) {
				reply = parsed;
				break;
			}
		} catch {}
	}
	if (!reply) throw new Error("Exa returned an empty response");
	if (reply.error) throw new Error(`Exa error: ${reply.error.message ?? "unknown"}`);
	if (reply.result?._meta?.["ai.exa/rateLimited"] === true) throw new Error("Exa's free search hit its rate limit");
	const payload = reply.result?.content?.find((item) => item.type === "text" && item.text?.trim())?.text ?? "";
	if (reply.result?.isError) throw new Error(payload || "Exa returned an error");
	const results = payload
		.split(/(?=^Title: )/m)
		.map((block) => {
			const title = block.match(/^Title: (.+)/m)?.[1]?.trim() ?? "";
			const url = block.match(/^URL: (.+)/m)?.[1]?.trim() ?? "";
			const start = block.search(/\n(?:Text|Highlights):\s*/);
			const snippet = start < 0 ? "" : block.slice(start).replace(/^\n(?:Text|Highlights):\s*/, "").replace(/\n---\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 500);
			return { title: title || url, url, snippet };
		})
		.filter((result) => result.url);
	if (results.length === 0) throw new Error(`Exa returned no results: ${payload.slice(0, 200)}`);
	return results.slice(0, count);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** A piece of HTML as plain text: tags dropped, entities decoded. */
function plainText(html: string): string {
	return html
		.replace(/<[^>]*>/g, "")
		.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
			const lower = code.toLowerCase();
			const point = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : lower.startsWith("#") ? parseInt(lower.slice(1), 10) : NaN;
			return Number.isNaN(point) ? ENTITIES[lower] ?? whole : String.fromCodePoint(point);
		})
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * The results on DuckDuckGo's HTML page. Plain text matching, not a DOM, so it runs in Node too (and so in unit tests).
 * Each result is a `<div class="result ...">` with an `a.result__a` (title, and a redirect link whose `uddg` holds the real
 * address) and an `a.result__snippet`. Ads have the class `result--ad`.
 */
export function parseDuckDuckGo(html: string, pageUrl: string, count: number): SearchResult[] {
	if (/anomaly-modal__box|challenge-form/.test(html)) throw new Error("DuckDuckGo asked for a bot check");
	const results: SearchResult[] = [];
	const anchor = (block: string, name: string) => block.match(new RegExp(`<a\\b([^>]*\\bclass="[^"]*\\b${name}\\b[^"]*"[^>]*)>([\\s\\S]*?)</a>`));
	for (const block of html.split(/(?=<div class="(?:[^"]*\s)?result(?:\s[^"]*)?")/).slice(1)) {
		if (/^<div class="[^"]*\bresult--ad\b/.test(block)) continue;
		const link = anchor(block, "result__a");
		const title = plainText(link?.[2] ?? "");
		const href = plainText(link?.[1]?.match(/\bhref="([^"]*)"/)?.[1] ?? "");
		let url: string | null = null;
		try {
			// Results are links through DuckDuckGo's redirect; the real address is in `uddg`.
			const redirect = new URL(href, pageUrl);
			const target = new URL(redirect.searchParams.get("uddg") ?? redirect.href);
			if (target.protocol === "http:" || target.protocol === "https:") url = target.href;
		} catch {}
		if (!title || !url) continue;
		results.push({ title, url, snippet: plainText(anchor(block, "result__snippet")?.[2] ?? "") });
		if (results.length >= count) break;
	}
	if (results.length === 0 && !/no-results/.test(html)) throw new Error("DuckDuckGo returned no readable results");
	return results;
}

export async function searchExa(query: string, count: number, signal?: AbortSignal): Promise<SearchResult[]> {
	const request = requestSignal(signal);
	try {
		const response = await fetch("https://mcp.exa.ai/mcp?tools=web_search_exa", {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "x-exa-source": "onyx" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search_exa", arguments: { query, numResults: count } } }),
			signal: request.signal,
		});
		const body = await response.text();
		if (!response.ok) throw new Error(`Exa error ${response.status}: ${body.slice(0, 200)}`);
		return parseExa(body, count);
	} finally {
		request.done();
	}
}

export async function searchDuckDuckGo(query: string, count: number, signal?: AbortSignal): Promise<SearchResult[]> {
	const url = new URL("https://html.duckduckgo.com/html/");
	url.searchParams.set("q", query);
	const request = requestSignal(signal);
	try {
		const response = await fetch(url.href, { headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; Onyx/0.2)" }, signal: request.signal });
		const body = await response.text();
		if (!response.ok) throw new Error(`DuckDuckGo error ${response.status}`);
		return parseDuckDuckGo(body, url.href, count);
	} finally {
		request.done();
	}
}

export async function search(query: string, count: number, signal?: AbortSignal): Promise<{ provider: string; results: SearchResult[] }> {
	try {
		return { provider: "Exa", results: await searchExa(query, count, signal) };
	} catch (exaError) {
		if (signal?.aborted) throw exaError;
		try {
			return { provider: "DuckDuckGo", results: await searchDuckDuckGo(query, count, signal) };
		} catch (duckError) {
			throw new Error(`Exa: ${message(exaError)}. DuckDuckGo: ${message(duckError)}.`);
		}
	}
}
