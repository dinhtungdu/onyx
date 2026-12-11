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

/** The results on DuckDuckGo's HTML page. Needs `DOMParser`, so it runs in Obsidian, not in plain Node. */
export function parseDuckDuckGo(html: string, pageUrl: string, count: number): SearchResult[] {
	const document = new DOMParser().parseFromString(html, "text/html");
	if (document.querySelector(".anomaly-modal__box, #challenge-form")) throw new Error("DuckDuckGo asked for a bot check");
	const results: SearchResult[] = [];
	for (const container of Array.from(document.querySelectorAll(".result"))) {
		if (container.classList.contains("result--ad")) continue;
		const anchor = container.querySelector(".result__a");
		const title = anchor?.textContent?.trim() ?? "";
		const href = anchor?.getAttribute("href")?.trim() ?? "";
		let url: string | null = null;
		try {
			// Results are links through DuckDuckGo's redirect; the real address is in `uddg`.
			const link = new URL(href, pageUrl);
			const target = new URL(link.searchParams.get("uddg") ?? link.href);
			if (target.protocol === "http:" || target.protocol === "https:") url = target.href;
		} catch {}
		if (!title || !url) continue;
		results.push({ title, url, snippet: container.querySelector(".result__snippet")?.textContent?.trim() ?? "" });
		if (results.length >= count) break;
	}
	if (results.length === 0 && !document.querySelector(".no-results__message")) throw new Error("DuckDuckGo returned no readable results");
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
