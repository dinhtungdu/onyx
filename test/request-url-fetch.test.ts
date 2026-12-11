import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { expect, test } from "vitest";
import { createRequestUrlFetch } from "../src/request-url-fetch.ts";

const reply = (status: number, body: string, headers: Record<string, string> = {}) =>
	({ status, headers, arrayBuffer: new TextEncoder().encode(body).buffer, text: body }) as RequestUrlResponse;

test("sends method, headers and body, and returns the real status, headers and body of an error", async () => {
	let seen: RequestUrlParam | undefined;
	const fetch = createRequestUrlFetch(async (request) => {
		seen = request;
		return reply(401, '{"error":"bad key"}', { "content-type": "application/json", "content-encoding": "gzip", "content-length": "99" });
	});
	const response = await fetch("https://api.example.com/v1", { method: "post", headers: { authorization: "Bearer x", "content-length": "5" }, body: "hello" });
	expect(seen).toMatchObject({ url: "https://api.example.com/v1", method: "POST", body: "hello", throw: false });
	expect(seen!.headers).toEqual({ authorization: "Bearer x" });
	expect(response.status).toBe(401);
	expect(response.headers.get("content-type")).toBe("application/json");
	expect(response.headers.get("content-encoding")).toBeNull();
	expect(await response.json()).toEqual({ error: "bad key" });
});

test("form bodies and typed arrays reach requestUrl as text and as exactly their own bytes", async () => {
	const seen: RequestUrlParam[] = [];
	const fetch = createRequestUrlFetch(async (request) => (seen.push(request), reply(200, "ok")));
	await fetch("https://x.test", { method: "POST", body: new URLSearchParams({ a: "1 2" }) });
	const view = new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4);
	await fetch("https://x.test", { method: "POST", body: view });
	expect(seen[0]!.body).toBe("a=1+2");
	expect(seen[0]!.headers!["content-type"]).toContain("application/x-www-form-urlencoded");
	expect([...new Uint8Array(seen[1]!.body as ArrayBuffer)]).toEqual([1, 2, 3]);
});

test("a 204 has no body, and a request that fails to connect becomes a fetch TypeError", async () => {
	const ok = createRequestUrlFetch(async () => reply(204, ""));
	expect((await ok("https://x.test")).body).toBeNull();
	const down = createRequestUrlFetch(async () => Promise.reject(new Error("net::ERR_CONNECTION_REFUSED")));
	await expect(down("https://x.test")).rejects.toThrow(/fetch failed: net::ERR_CONNECTION_REFUSED/);
});

test("an abort rejects at once, before or during the request, while the request finishes unseen", async () => {
	let finish!: () => void;
	let finished = false;
	const fetch = createRequestUrlFetch(() => new Promise((resolve) => (finish = () => ((finished = true), resolve(reply(200, "late"))))));
	const early = AbortSignal.abort();
	await expect(fetch("https://x.test", { signal: early })).rejects.toMatchObject({ name: "AbortError" });
	const controller = new AbortController();
	const pending = fetch("https://x.test", { signal: controller.signal });
	setTimeout(() => controller.abort(), 10);
	await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	expect(finished).toBe(false);
	finish();
});
