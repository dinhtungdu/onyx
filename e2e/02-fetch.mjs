// The platform fetch inside Obsidian: Obsidian's own fetch is CORS-blocked, the plugin's reaches the provider.
// Desktop: Node fetch. Mobile mode: the WebView fetch for routes on the allow-list in src/mobile-fetch.ts, `requestUrl` for
// every other route. Local servers stand in for providers; a scenario puts a server on the allow-list with `allow(server)`.
import http from "node:http";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A local server that records every request it gets. `cors` makes it answer preflights and add the CORS headers. */
async function startServer(cors) {
	const seen = [];
	const state = { seen, closedStreams: 0 };
	const server = http.createServer((req, res) => {
		seen.push(`${req.method} ${req.url}`);
		if (cors) {
			res.setHeader("access-control-allow-origin", req.headers.origin ?? "*");
			res.setHeader("access-control-allow-headers", "*");
			res.setHeader("access-control-allow-methods", "*");
			res.setHeader("access-control-allow-private-network", "true");
		}
		if (req.method === "OPTIONS") return res.writeHead(204).end();
		req.resume();
		if (req.url === "/stream") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			let n = 0;
			const timer = setInterval(() => {
				res.write(`data: ${n++}\n\n`);
				if (n === 6) (clearInterval(timer), res.end());
			}, 250);
			res.on("close", () => (clearInterval(timer), state.closedStreams++));
		} else if (req.url === "/endless") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			const timer = setInterval(() => res.write("data: tick\n\n"), 100);
			res.on("close", () => (clearInterval(timer), state.closedStreams++));
		} else {
			res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
		}
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	return { ...state, state, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

/** Adds the server to the Android allow-list (a test build exposes it). Returns what to call to take it off again. */
async function allow(obs, server) {
	const route = server.base.replace("http://", "") + "/";
	await obs.eval(`(app.plugins.getPlugin('onyx-agent').test.streamingRoutes.push(${JSON.stringify(route)}), true)`);
	return () => obs.eval(`(() => { const r = app.plugins.getPlugin('onyx-agent').test.streamingRoutes; r.splice(r.indexOf(${JSON.stringify(route)}), 1); return true; })()`);
}

/** Runs in the renderer: POST like a provider SDK does (non-simple: Authorization and JSON), return when chunks arrived. */
const readChunks = (url, stopAfter) => `(async () => {
  const p = app.plugins.getPlugin('onyx-agent'), ac = new AbortController(), t0 = performance.now(), times = [];
  const r = await p.test.platformFetch(${JSON.stringify(url)}, { method: "POST", headers: { authorization: "Bearer fake", "content-type": "application/json" }, body: '{"a":1}', signal: ac.signal });
  const reader = r.body.getReader();
  let error = null;
  try {
    while (true) {
      const { done } = await reader.read();
      if (done) break;
      times.push(Math.round(performance.now() - t0));
      if (times.length === ${stopAfter}) { ac.abort(); }
    }
  } catch (e) { error = e.name; }
  return { status: r.status, times, error };
})()`;

export default async function (obs, t) {
	await t.step("a CORS-enabled SSE server streams through the plugin's fetch, spread over time", async () => {
		const server = await startServer(true);
		const disallow = await allow(obs, server);
		try {
			const r = await obs.eval(readChunks(`${server.base}/stream`, 99));
			t.log(`chunks arrived at ms: ${r.times.join(", ")}; server saw: ${server.seen.join(" | ")}`);
			t.check(r.status === 200 && r.times.length >= 4, `expected a spread of chunks, got ${JSON.stringify(r)}`);
			t.check(r.times.at(-1) - r.times[0] > 800, "the chunks all arrived together, so the answer was not streamed");
			t.check(server.seen.filter((s) => s.startsWith("POST")).length === 1, `the request must reach the server once: ${server.seen}`);
		} finally {
			await disallow();
			await server.close();
		}
	});
	await t.step("abort on the fetch path stops the request: the server sees the connection close", async () => {
		const server = await startServer(true);
		const disallow = await allow(obs, server);
		try {
			const r = await obs.eval(readChunks(`${server.base}/endless`, 3));
			t.check(r.error === "AbortError", `expected the read to reject with AbortError, got ${JSON.stringify(r)}`);
			for (let i = 0; i < 20 && !server.state.closedStreams; i++) await sleep(100);
			t.check(server.state.closedStreams === 1, "the server's connection stayed open after the abort");
		} finally {
			await disallow();
			await server.close();
		}
	});
	if (obs.mobile) {
		const post = (server, path) => obs.eval(`(async () => { const p = app.plugins.getPlugin('onyx-agent'); const r = await p.test.platformFetch(${JSON.stringify(`${server.base}${path}`)}, { method: "POST", headers: { authorization: "Bearer fake", "content-type": "application/json" }, body: '{"a":1}' }); return { status: r.status, body: await r.text() }; })()`);
		const count = (server, method) => server.seen.filter((s) => s.startsWith(method)).length;
		await t.step("mobile mode: a route that is not on the allow-list goes straight to requestUrl: one POST, no preflight, never twice", async () => {
			const server = await startServer(true); // it would even allow CORS, but nobody checked its route
			try {
				const r = await post(server, "/json");
				t.check(r.status === 200 && r.body === '{"ok":true}', `unexpected: ${JSON.stringify(r)}`);
				t.log("server saw:", server.seen.join(" | "));
				t.check(server.seen.join() === "POST /json", `expected exactly one POST and no preflight, saw ${server.seen}`);
			} finally {
				await server.close();
			}
		});
		await t.step("mobile mode: a listed route that starts refusing the preflight falls back once, and is remembered", async () => {
			const server = await startServer(false);
			const disallow = await allow(obs, server);
			try {
				const first = await post(server, "/json");
				t.check(first.status === 200 && first.body === '{"ok":true}', `the fallback did not answer: ${JSON.stringify(first)}`);
				t.log("server saw after the first call:", server.seen.join(" | "));
				t.check(count(server, "POST") === 1, `the real request must reach the server once, saw ${server.seen}`);
				t.check(count(server, "OPTIONS") >= 1, "expected the failed preflight of the first try");
				const optionsBefore = count(server, "OPTIONS");
				await post(server, "/json");
				t.check(count(server, "OPTIONS") === optionsBefore, "the second call tried fetch again instead of remembering the route");
				t.check(count(server, "POST") === 2, "the second call did not reach the server");
			} finally {
				await disallow();
				await server.close();
			}
		});
	}
	await t.step("Obsidian's own fetch fails on CORS for api.openai.com (why the swap exists)", async () => {
		const r = await obs.eval(`fetch("https://api.openai.com/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer sk-fake", "content-type": "application/json" }, body: "{}" }).then((r) => "status " + r.status, (e) => "error " + e.message)`);
		t.log("global fetch:", r);
		t.check(r.startsWith("error"), `expected a CORS failure, got ${r}`);
	});
	await t.step("the plugin's fetch gets a real 401 from api.openai.com with a fake key", async () => {
		const r = await obs.eval(`(async () => {
		  const p = app.plugins.getPlugin('onyx-agent');
		  const m = p.models.getModel("openai", "gpt-4o-mini") ?? p.models.getModels("openai")[0];
		  const a = await p.models.complete(m, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] }, { apiKey: "sk-fake" });
		  return { stop: a.stopReason, err: a.errorMessage };
		})()`);
		t.log("plugin fetch:", r.err?.slice(0, 110));
		t.check(r.stop === "error" && /401/.test(r.err) && !/Failed to fetch/.test(r.err), `unexpected: ${JSON.stringify(r)}`);
	});
	await t.step("OAuth flows load in the bundle: Copilot login reaches GitHub's device-code step", async () => {
		const r = await obs.eval(`(async () => {
		  const p = app.plugins.getPlugin('onyx-agent'), ac = new AbortController(), events = [];
		  const login = p.models.login("github-copilot", "oauth", { signal: ac.signal,
		    prompt: async (q) => { events.push("prompt:" + q.type); return ""; },
		    notify: (e) => { events.push(e.type); if (e.type === "device_code") ac.abort(); } }).catch(() => "ended");
		  await Promise.race([login, new Promise((r) => setTimeout(r, 20000))]);
		  return events;
		})()`);
		t.check(r.includes("device_code"), `events: ${r}`);
	});
}
