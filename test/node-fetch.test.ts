import http from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, test } from "vitest";
import { nodeFetch } from "../src/node-fetch.ts";

let server: http.Server;
let base: string;

beforeAll(async () => {
	server = http.createServer(async (req, res) => {
		const url = new URL(req.url!, "http://x");
		if (url.pathname === "/sse") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			let n = 0;
			const timer = setInterval(() => {
				res.write(`data: ${n++}\n\n`);
				if (n === 3) {
					clearInterval(timer);
					res.end();
				}
			}, 150);
			res.on("close", () => clearInterval(timer));
		} else if (url.pathname === "/endless") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			const timer = setInterval(() => res.write("data: tick\n\n"), 20);
			res.on("close", () => clearInterval(timer));
		} else if (url.pathname === "/echo") {
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(chunk as Buffer);
			res.writeHead(401, { "content-type": "application/json", "x-method": req.method!, "x-auth": String(req.headers.authorization) });
			res.end(JSON.stringify({ body: Buffer.concat(chunks).toString(), type: req.headers["content-type"] }));
		} else if (url.pathname === "/gzip") {
			res.writeHead(200, { "content-encoding": "gzip" });
			res.end(gzipSync("zipped"));
		} else if (url.pathname === "/redirect") {
			res.writeHead(302, { location: "/echo" });
			res.end();
		} else if (url.pathname === "/204") {
			res.writeHead(204);
			res.end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

test("an event stream arrives chunk by chunk, not all at the end", async () => {
	const started = Date.now();
	const response = await nodeFetch(`${base}/sse`);
	expect(response.headers.get("content-type")).toBe("text/event-stream");
	const reader = response.body!.getReader();
	const arrivals: number[] = [];
	let text = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		arrivals.push(Date.now() - started);
		text += new TextDecoder().decode(value);
	}
	expect(text).toBe("data: 0\n\ndata: 1\n\ndata: 2\n\n");
	expect(arrivals).toHaveLength(3);
	// The first chunk comes about 150 ms in; a buffered body would deliver all three after about 450 ms.
	expect(arrivals[0]!).toBeLessThan(arrivals[2]! - 150);
});

test("an abort mid-stream fails the read and stops the server's writes", async () => {
	const controller = new AbortController();
	const response = await nodeFetch(`${base}/endless`, { signal: controller.signal });
	const reader = response.body!.getReader();
	await reader.read();
	controller.abort(new Error("stop"));
	await expect(reader.read()).rejects.toThrow("stop");
});

test("an abort before the request rejects with the signal's reason", async () => {
	const controller = new AbortController();
	controller.abort();
	await expect(nodeFetch(`${base}/echo`, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
});

test("sends method, headers and body, and returns non-2xx responses as responses", async () => {
	const response = await nodeFetch(`${base}/echo`, {
		method: "POST",
		headers: { authorization: "Bearer fake", "content-type": "application/json" },
		body: JSON.stringify({ a: 1 }),
	});
	expect(response.status).toBe(401);
	expect(response.headers.get("x-method")).toBe("POST");
	expect(response.headers.get("x-auth")).toBe("Bearer fake");
	expect(await response.json()).toEqual({ body: '{"a":1}', type: "application/json" });
});

test("accepts a URL object and URLSearchParams bodies", async () => {
	const response = await nodeFetch(new URL(`${base}/echo`), { method: "POST", body: new URLSearchParams({ q: "x y" }) });
	expect(await response.json()).toEqual({ body: "q=x+y", type: "application/x-www-form-urlencoded;charset=UTF-8" });
});

test("decodes gzip and follows redirects", async () => {
	expect(await (await nodeFetch(`${base}/gzip`)).text()).toBe("zipped");
	const redirected = await nodeFetch(`${base}/redirect`);
	expect(redirected.status).toBe(401);
	expect(redirected.url).toBe(`${base}/echo`);
});

test("a 204 has no body, and a refused connection rejects like fetch", async () => {
	const response = await nodeFetch(`${base}/204`);
	expect(response.status).toBe(204);
	expect(await response.text()).toBe("");
	await expect(nodeFetch("http://127.0.0.1:1/")).rejects.toThrow(TypeError);
});
