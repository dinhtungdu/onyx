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
		// Desktop streams: many text deltas arrive over time. Android (requestUrl) delivers the whole body at once: the deltas
		// all arrive together. Logged, not asserted for desktop, because the spread depends on the provider's speed.
		await t.step("the answer streams on desktop and arrives whole in mobile mode", async () => {
			const r = await obs.eval(`(async () => {
			  const p = app.plugins.getPlugin('onyx-agent');
			  const avail = await p.models.getAvailable("github-copilot");
			  const cheap = avail.find((m) => /mini|haiku|flash|nano/i.test(m.id)) ?? avail[0];
			  const times = [], t0 = performance.now();
			  const stream = p.models.stream(cheap, { messages: [{ role: "user", content: "Count from 1 to 40, separated by spaces, with no other text.", timestamp: Date.now() }] });
			  for await (const e of stream) if (e.type === "text_delta") times.push(Math.round(performance.now() - t0));
			  return { model: cheap.id, deltas: times.length, firstMs: times[0], lastMs: times.at(-1) };
			})()`);
			t.log(`${obs.mobile ? "mobile mode" : "desktop"}: ${r.deltas} text deltas, first at ${r.firstMs} ms, last at ${r.lastMs} ms (spread ${r.lastMs - r.firstMs} ms)`);
			t.check(r.deltas > 0, `no text deltas: ${JSON.stringify(r)}`);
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
