// The fetch the bundle uses in place of the global one (see esbuild.config.mjs and src/shims/fetch.ts). Obsidian's own
// fetch is CORS-blocked for the model providers. Desktop uses the Node fetch, which streams and cancels. Android uses
// `requestUrl`. The Node fetch loads on first use, so Android never touches `node:http`.
import { requestUrl } from "obsidian";
import { isMobile } from "./platform.ts";
import { createRequestUrlFetch } from "./request-url-fetch.ts";

const mobileFetch = createRequestUrlFetch(requestUrl);

export async function platformFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	if (isMobile()) return mobileFetch(input, init);
	const { nodeFetch } = await import("./node-fetch.ts");
	return nodeFetch(input, init);
}
