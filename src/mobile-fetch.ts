// The Android fetch. The WebView's own fetch streams the answer and a real abort ends the request, but CORS blocks it
// for many providers, and a request that gets through the server while its answer is hidden by CORS would run twice
// if we then sent it again, which costs money. So the WebView fetch is used only for the routes in STREAMING_ROUTES,
// which were checked to send CORS headers on the preflight and on the real answer. Every other route goes straight to
// `requestUrl` (see request-url-fetch.ts): the answer arrives whole, and nothing is ever sent twice.
//
// Safety net: when a listed route fails before any response arrives (its preflight started failing, which means the
// real request was never sent), the request goes through `requestUrl` and the route is remembered for the session.
//
// To add a route: check from Obsidian's page (`fetch(url, { method: "POST", headers: <the SDK's headers> })`) that a
// real POST with a fake key comes back with a readable status (a 401 is fine), then confirm a live answer streams on
// the phone. Add the host and path prefix below, and note it in AGENTS.md. A route that only works on a path prefix
// (Copilot's /chat/completions but not /responses) must list that path.
//
// Checked from desktop Obsidian's origin `app://obsidian.md` (readable real answers), and with `curl` for the phone's
// origins (`http://localhost`, `capacitor://localhost`). Live streaming confirmed for Copilot only. Not listed on
// purpose: api.openai.com (its error answers had no CORS headers from desktop's origin), chatgpt.com (preflight
// refused), api.mistral.ai (refused the OpenAI SDK's headers), openrouter.ai/api/v1/messages, Copilot /v1/messages
// and /responses (preflight refused).
export const STREAMING_ROUTES: string[] = [
	"api.anthropic.com/v1/messages", // needs `anthropic-dangerous-direct-browser-access`, which pi-ai always sends
	"openrouter.ai/api/v1/chat/completions",
	"generativelanguage.googleapis.com/v1beta/models/",
	"api.groq.com/openai/v1/chat/completions",
	"api.x.ai/v1/responses",
	"api.deepseek.com/chat/completions",
	"api.individual.githubcopilot.com/chat/completions",
	"api.githubcopilot.com/chat/completions",
];

const blockedRoutes = new Set<string>();

/** Forget which routes failed their preflight. For tests. */
export function forgetBlockedRoutes(): void {
	blockedRoutes.clear();
}

export function createMobileFetch(webFetch: typeof fetch, viaRequestUrl: typeof fetch, routes: readonly string[] = STREAMING_ROUTES): typeof fetch {
	return async (input, init) => {
		const request = input instanceof Request ? input : undefined;
		const { host, pathname } = new URL(request ? request.url : String(input));
		const route = host + pathname;
		const body = init?.body ?? undefined;
		// A stream can be read once, so it cannot be sent twice. `requestUrl` reads it whole anyway.
		const useRequestUrl = !routes.some((prefix) => route.startsWith(prefix)) || blockedRoutes.has(route) || (typeof ReadableStream !== "undefined" && body instanceof ReadableStream);
		if (useRequestUrl) return viaRequestUrl(input, init);
		try {
			return await webFetch(request ? request.clone() : input, init);
		} catch (error) {
			const signal = init?.signal ?? request?.signal;
			if (!(error instanceof TypeError) || signal?.aborted) throw error;
			blockedRoutes.add(route);
			return viaRequestUrl(input, init);
		}
	};
}
