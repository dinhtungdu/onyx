// The fetch the bundle uses in place of the global one (see esbuild.config.mjs and src/shims/fetch.ts). Obsidian's own
// fetch is CORS-blocked for some model providers. Desktop uses the Node fetch, which streams and cancels. Android tries
// the WebView's fetch first and falls back to `requestUrl` for hosts that refuse it (see mobile-fetch.ts). The Node
// fetch loads on first use, so Android never touches `node:http`.
import { requestUrl } from "obsidian";
import { createMobileFetch } from "./mobile-fetch.ts";
import { isMobile } from "./platform.ts";
import { createRequestUrlFetch } from "./request-url-fetch.ts";

// The bundle replaces `globalThis.fetch` with this very function, so `Reflect.get` is how the WebView's own is reached.
const webFetch: typeof fetch = (input, init) => Reflect.get(globalThis, "fetch")(input, init);
const mobileFetch = createMobileFetch(webFetch, createRequestUrlFetch(requestUrl));

export async function platformFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	if (isMobile()) return mobileFetch(input, init);
	const { nodeFetch } = await import("./node-fetch.ts");
	return nodeFetch(input, init);
}
