// The Node fetch inside Obsidian: Obsidian's own fetch is CORS-blocked, the plugin's reaches the provider.
export default async function (obs, t) {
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
