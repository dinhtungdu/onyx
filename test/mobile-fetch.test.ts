import { beforeEach, expect, test } from "vitest";
import { createMobileFetch, forgetBlockedRoutes } from "../src/mobile-fetch.ts";

beforeEach(forgetBlockedRoutes);

const ok = (text: string) => new Response(text);

// Test hosts that are on the allow-list. `api.z.test` is not.
const ROUTES = ["api.a.test/", "api.b.test/", "api.c.test/", "api.d.test/", "api.e.test/", "api.g.test/"];

function setup(web: typeof fetch) {
	const viaRequestUrl: string[] = [];
	const fetch = createMobileFetch(web, async (input) => (viaRequestUrl.push(String(input)), ok("whole")), ROUTES);
	return { fetch, viaRequestUrl };
}

test("a route that is not on the allow-list goes straight to requestUrl, with no fetch attempt", async () => {
	let tried = false;
	const { fetch, viaRequestUrl } = setup(async () => ((tried = true), ok("web")));
	expect(await (await fetch("https://api.z.test/v1", { method: "POST", body: "{}" })).text()).toBe("whole");
	expect(tried).toBe(false);
	expect(viaRequestUrl).toEqual(["https://api.z.test/v1"]);
});

test("the real list: Anthropic and Copilot /chat/completions use fetch; OpenAI, ChatGPT and Copilot /v1/messages and /responses do not", async () => {
	const web: string[] = [];
	const whole: string[] = [];
	const fetch = createMobileFetch(
		async (input) => (web.push(String(input)), ok("web")),
		async (input) => (whole.push(String(input)), ok("whole")),
	);
	const urls = [
		"https://api.anthropic.com/v1/messages",
		"https://api.individual.githubcopilot.com/chat/completions",
		"https://api.openai.com/v1/responses",
		"https://chatgpt.com/backend-api/codex/responses",
		"https://api.individual.githubcopilot.com/v1/messages",
		"https://api.individual.githubcopilot.com/responses",
	];
	for (const url of urls) await fetch(url, { method: "POST", body: "{}" });
	expect(web).toEqual(urls.slice(0, 2));
	expect(whole).toEqual(urls.slice(2));
});

test("a request the WebView fetch answers never touches requestUrl", async () => {
	const { fetch, viaRequestUrl } = setup(async () => new Response("web", { status: 401 }));
	const response = await fetch("https://api.a.test/v1", { method: "POST", body: "{}" });
	expect(response.status).toBe(401); // an error status is still an answer
	expect(await response.text()).toBe("web");
	expect(viaRequestUrl).toEqual([]);
});

test("fetch fails before a response: requestUrl runs once, and the route is remembered", async () => {
	const tried: string[] = [];
	const { fetch, viaRequestUrl } = setup(async (input) => {
		tried.push(String(input));
		throw new TypeError("Failed to fetch");
	});
	expect(await (await fetch("https://api.b.test/v1", { method: "POST", body: "{}" })).text()).toBe("whole");
	expect(tried).toEqual(["https://api.b.test/v1"]);
	expect(viaRequestUrl).toEqual(["https://api.b.test/v1"]);

	// The same route again (query or not) goes straight to requestUrl. Another route on the same host, and another host,
	// still try fetch first: one host can have routes that allow CORS and routes that do not.
	await fetch("https://api.b.test/v1?beta=true", { method: "POST", body: "{}" });
	await fetch("https://api.b.test/chat", { method: "POST", body: "{}" });
	await fetch("https://api.c.test/v1", { method: "POST", body: "{}" });
	expect(tried).toEqual(["https://api.b.test/v1", "https://api.b.test/chat", "https://api.c.test/v1"]);
	expect(viaRequestUrl).toEqual(["https://api.b.test/v1", "https://api.b.test/v1?beta=true", "https://api.b.test/chat", "https://api.c.test/v1"]);
});

test("fetch fails in the middle of the answer: the error reaches the caller and nothing is sent again", async () => {
	const { fetch, viaRequestUrl } = setup(async () => {
		const body = new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
			},
			pull() {
				throw new TypeError("network error");
			},
		});
		return new Response(body);
	});
	const response = await fetch("https://api.d.test/v1", { method: "POST", body: "{}" });
	await expect(response.text()).rejects.toThrow("network error");
	expect(viaRequestUrl).toEqual([]);
	// The route stays on fetch: the next request tries it again.
	await fetch("https://api.d.test/v1", { method: "POST", body: "{}" });
	expect(viaRequestUrl).toEqual([]);
});

test("an abort or a non-network error is not a CORS failure: no fallback, the route is not blocked", async () => {
	let mode: "abort" | "other" | "ok" = "abort";
	const controller = new AbortController();
	const { fetch, viaRequestUrl } = setup(async () => {
		if (mode === "abort") throw new TypeError("Failed to fetch"); // some engines throw a TypeError on abort
		if (mode === "other") throw new RangeError("bad");
		return ok("web");
	});
	controller.abort();
	await expect(fetch("https://api.e.test/v1", { signal: controller.signal })).rejects.toThrow("Failed to fetch");
	mode = "other";
	await expect(fetch("https://api.e.test/v1")).rejects.toThrow("bad");
	expect(viaRequestUrl).toEqual([]);
	mode = "ok";
	expect(await (await fetch("https://api.e.test/v1")).text()).toBe("web");
});

test("a Request input is cloned, so the body is still there for the fallback", async () => {
	let seenBody = "";
	const fetch = createMobileFetch(
		async () => {
			throw new TypeError("Failed to fetch");
		},
		async (input) => ((seenBody = await (input as Request).text()), ok("whole")),
		["api.f.test/"],
	);
	await fetch(new Request("https://api.f.test/v1", { method: "POST", body: "payload" }));
	expect(seenBody).toBe("payload");
});

test("a stream body goes straight to requestUrl, because it could not be sent twice", async () => {
	let tried = false;
	const { fetch, viaRequestUrl } = setup(async () => ((tried = true), ok("web")));
	const body = new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array([1])), c.close()) });
	await fetch("https://api.g.test/v1", { method: "POST", body });
	expect(tried).toBe(false);
	expect(viaRequestUrl).toHaveLength(1);
});
