// A live answer from GitHub Copilot through the plugin. Reads only the `github-copilot` entry of ~/.pi/agent/auth.json
// (Copilot's refresh does not rotate the GitHub token, so Tung's pi CLI is unaffected), writes it only to the test
// vault's local storage, and removes it afterwards. Skip with ONYX_E2E_LIVE=0.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export default async function (obs, t) {
	if (process.env.ONYX_E2E_LIVE === "0") return t.log("skipped (ONYX_E2E_LIVE=0)");
	let entry;
	try {
		entry = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"))["github-copilot"];
	} catch {}
	if (!entry) return t.log("skipped: no github-copilot entry in ~/.pi/agent/auth.json");
	// Only into this vault's local storage (the credential store), and removed in `finally`.
	await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", { "github-copilot": ${JSON.stringify(entry)} }); return true; })()`);
	try {
		await t.step("a cheap Copilot model replies \"onyx\" through the platform fetch (Node on desktop, requestUrl in mobile mode)", async () => {
			const r = await obs.eval(`(async () => {
			  const p = app.plugins.getPlugin('onyx-agent'), { piAi } = p.test;
			  await p.models.refresh({ providers: ["github-copilot"] }).catch(() => {});
			  const avail = await p.models.getAvailable("github-copilot");
			  const cheap = avail.find((m) => /mini|haiku|flash|nano/i.test(m.id)) ?? avail[0];
			  if (!cheap) return { error: "no available github-copilot model", available: avail.length };
			  const a = await p.models.complete(cheap, { systemPrompt: "Reply with exactly one lowercase word.", messages: [{ role: "user", content: "Reply with the word onyx.", timestamp: Date.now() }] });
			  return { model: cheap.id, stop: a.stopReason, error: a.errorMessage, text: a.content.filter((c) => c.type === "text").map((c) => c.text).join("") };
			})()`);
			t.log("model:", r.model, "answer:", JSON.stringify(r.text));
			t.check(!r.error && /onyx/i.test(r.text), `live call failed: ${JSON.stringify(r)}`);
		});
		// Both platforms stream when the provider allows it: text deltas arrive over time. Through requestUrl they all arrive
		// together. Copilot answers a CORS preflight only on /chat/completions, so on Android its openai-completions models
		// stream and its anthropic-messages and openai-responses models arrive whole (no response, so requestUrl takes over).
		await t.step("the answer streams (desktop: Node fetch, mobile mode: the WebView fetch, whole where the route refuses CORS)", async () => {
			const r = await obs.eval(`(async () => {
			  const p = app.plugins.getPlugin('onyx-agent');
			  const avail = await p.models.getAvailable("github-copilot");
			  const out = {};
			  for (const api of ["openai-completions", "anthropic-messages", "openai-responses"]) {
			    const m = avail.find((x) => x.api === api);
			    if (!m) continue;
			    const times = [], t0 = performance.now();
			    for await (const e of p.models.stream(m, { messages: [{ role: "user", content: "Write 15 numbered one-sentence facts about the sea, one per line, no other text.", timestamp: Date.now() }] })) if (e.type === "text_delta") times.push(Math.round(performance.now() - t0));
			    out[api] = { model: m.id, deltas: times.length, spreadMs: times.length ? times.at(-1) - times[0] : 0 };
			  }
			  return out;
			})()`);
			for (const [api, x] of Object.entries(r)) t.log(`${obs.mobile ? "mobile mode" : "desktop"} ${api} (${x.model}): ${x.deltas} text deltas over ${x.spreadMs} ms`);
			const completions = r["openai-completions"];
			t.check(Object.values(r).every((x) => x.deltas > 0), `no text deltas: ${JSON.stringify(r)}`);
			t.check(!completions || completions.spreadMs > 100, `the /chat/completions answer did not stream: ${JSON.stringify(completions)}`);
		});
		await t.step("the same model answers in the durable chat", async () => {
			const r = await obs.eval(`(async () => {
			  const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test;
			  const avail = await p.models.getAvailable("github-copilot");
			  const cheap = avail.find((m) => /mini|haiku|flash|nano/i.test(m.id)) ?? avail[0];
			  await p.chat.setModel({ provider: "github-copilot", modelId: cheap.id });
			  const s = await (await p.chat.send("Reply with the single word: onyx")).wait(ctx);
			  const view = await (await p.chat.conversation.watch(ctx)).value;
			  const last = view.entries.filter((e) => e.kind === "pi.assistant").at(-1);
			  return { status: s.status, text: JSON.stringify(last?.model?.[0]?.content ?? "") };
			})()`);
			t.log("chat answer:", r.text.slice(0, 120));
			t.check(r.status === "done" && /onyx/i.test(r.text), JSON.stringify(r));
		});
		await t.step("the Onyx chat view shows the live answer, at phone width", async () => {
			const viewport = (w, h) => run("agent-browser", ["--session", `onyx-${obs.port}`, "--cdp", String(obs.port), "set", "viewport", String(w), String(h)]).catch(() => {});
			await viewport(390, 844);
			await obs.eval(`(() => { app.commands.executeCommandById("onyx-agent:open-onyx"); app.workspace.rightSplit.expand(); return true; })()`);
			await new Promise((r) => setTimeout(r, 1500));
			const text = await obs.eval(`document.querySelector(".workspace-leaf-content[data-type='onyx-chat']")?.innerText ?? ""`);
			await obs.screenshot(obs.mobile ? "03-live-chat-mobile-mode" : "03-live-chat");
			await viewport(1280, 800);
			t.check(/onyx/i.test(text), "the chat view does not show the answer");
		});
	} finally {
		await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", null); return true; })()`);
	}
}
