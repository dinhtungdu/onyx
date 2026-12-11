// The Android fetch: try the WebView's own fetch first, because it streams the answer and a real abort ends the request.
// Many providers refuse the WebView's origin (CORS). When fetch fails before any response arrives, the request goes
// through `requestUrl` instead (see request-url-fetch.ts), and the route is remembered, so a blocked route pays for one
// failed try per session, not one per request. The memory is per host and path, not per host: GitHub Copilot answers a
// preflight on /chat/completions but not on /v1/messages or /responses, so one host has both kinds of route.
//
// Can a request run twice? A fetch that rejects with a TypeError got no response. When a non-simple request (any
// Authorization header, JSON body) is refused, the browser's preflight failed and the real request was never sent. The
// one way to send twice: the server got the request and its answer reached the page without CORS headers. Then the
// browser hides the answer, and this code sends the request again. That happens once per route per session at most.
// A network drop after the body went out looks the same.

const blockedRoutes = new Set<string>();

/** Forget which routes were blocked. For tests. */
export function forgetBlockedRoutes(): void {
	blockedRoutes.clear();
}

export function createMobileFetch(webFetch: typeof fetch, viaRequestUrl: typeof fetch): typeof fetch {
	return async (input, init) => {
		const request = input instanceof Request ? input : undefined;
		const url = request ? request.url : String(input);
		const { host, pathname } = new URL(url);
		const route = host + pathname;
		const body = init?.body ?? undefined;
		// A stream can be read once, so it cannot be sent twice. `requestUrl` reads it whole anyway.
		if (blockedRoutes.has(route) || (typeof ReadableStream !== "undefined" && body instanceof ReadableStream)) return viaRequestUrl(input, init);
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
