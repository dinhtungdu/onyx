// A live Copilot model runs deep research on a small topic, with the real keyless search and real pages (so this one needs
// the internet). Checks the note under Research/: citations in the text and a Sources list, and the card. Same auth rules as
// 03-live-copilot.mjs: only the `github-copilot` entry of ~/.pi/agent/auth.json, written only to this test vault's local
// storage and removed afterwards. Skip with ONYX_E2E_LIVE=0.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export default async function (obs, t) {
	if (process.env.ONYX_E2E_LIVE === "0") return t.log("skipped (ONYX_E2E_LIVE=0)");
	let entry;
	try {
		entry = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"))["github-copilot"];
	} catch {}
	if (!entry) return t.log("skipped: no github-copilot entry in ~/.pi/agent/auth.json");
	await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", { "github-copilot": ${JSON.stringify(entry)} }); return true; })()`);
	try {
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		await t.step("a Copilot model researches a small topic and saves a cited note", async () => {
			const started = Date.now();
			// Other scenarios (11-deep-research) leave notes in Research/, so only the notes this run adds count.
			const before = await obs.eval(`app.vault.getFiles().map((f) => f.path).filter((p) => p.startsWith("Research/"))`);
			// A run takes minutes and one DevTools call gives up after 30 seconds, so it runs in the page and this polls for it.
			await obs.eval(`(() => { window.__live = undefined; (async () => {
			  const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test;
			  await p.models.refresh({ providers: ["github-copilot"] }).catch(() => {});
			  const avail = await p.models.getAvailable("github-copilot");
			  const cheap = avail.find((m) => m.id === "claude-haiku-4.5") ?? avail.find((m) => /haiku/i.test(m.id)) ?? avail.find((m) => /mini|flash|nano/i.test(m.id)) ?? avail[0];
			  if (!cheap) return { error: "no available github-copilot model" };
			  await p.chat.setModel({ provider: "github-copilot", modelId: cheap.id });
			  const s = await (await p.chat.send("Deep research: What is the Zettelkasten note-taking method, who developed it, and how do people use it with Obsidian?")).wait(ctx);
			  const view = await p.chat.conversation.context(ctx);
			  const calls = view.messages.filter((m) => m.role === "assistant").flatMap((m) => m.content.filter((c) => c.type === "toolCall").map((c) => c.name));
			  const result = view.messages.filter((m) => m.role === "toolResult").at(-1);
			  const last = view.messages.filter((m) => m.role === "assistant").at(-1);
			  return { model: cheap.id, status: s.status, calls, tool: result ? { error: !!result.isError, text: result.content.map((c) => c.text ?? "").join("") } : null, answer: last.content.filter((c) => c.type === "text").map((c) => c.text).join("") };
			})().then((v) => (window.__live = v), (e) => (window.__live = { error: String(e) })); return true; })()`);
			let r;
			while (!(r = await obs.eval(`window.__live ?? null`))) {
				t.check(Date.now() - started < 12 * 60_000, "the run took longer than 12 minutes");
				await new Promise((resolve) => setTimeout(resolve, 3000));
			}
			const seconds = Math.round((Date.now() - started) / 1000);
			t.check(!r.error, r.error);
			t.log("model:", r.model, `· ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
			t.log("answer:", JSON.stringify(r.answer));
			t.check(r.status === "done" && r.calls.includes("deep_research"), `status ${r.status}; calls ${r.calls}; tool: ${r.tool?.text.slice(0, 300)}`);
			t.check(r.tool && !r.tool.error, `the tool failed: ${r.tool?.text.slice(0, 400)}`);
			const files = (await obs.eval(`app.vault.getFiles().map((f) => f.path).filter((p) => p.startsWith("Research/"))`)).filter((p) => !before.includes(p));
			t.check(files.length === 1, `new files in Research/: ${files}`);
			const body = readFileSync(join(obs.vault, files[0]), "utf8");
			const [text, sources = ""] = body.split("\n## Sources\n");
			const list = sources.trim().split("\n").filter((l) => /^\d+\. \[.*\]\(https?:\/\/.+\)$/.test(l));
			const cited = new Set([...text.matchAll(/\\\[(\d{1,3})\\\]/g)].map((m) => Number(m[1])));
			t.log("note:", files[0], `${body.length} characters; ${list.length} sources; ${cited.size} cited`);
			t.check(text.startsWith("> Deep research · ") && /## Summary\n/.test(text), `note start: ${JSON.stringify(body.slice(0, 300))}`);
			t.check(list.length >= 3 && cited.size >= 2 && [...cited].every((n) => n >= 1 && n <= list.length), `${list.length} sources, citations ${[...cited]}`);
			const link = files[0].replace(/\.md$/, "");
			t.check(r.answer.includes(`[[${link}]]`), "the answer does not link the note");
			const summary = (body.match(/## Summary\n+([\s\S]*?)(?=\n#{1,3} |$)/)?.[1] ?? "").trim().split("\n").slice(0, 10).join("\n");
			t.log("summary:", JSON.stringify(summary));
			const card = await obs.eval(`(() => { const c = document.querySelector(".onyx-research"); return c ? { state: c.dataset.state, ended: c.querySelector(".onyx-research-ended").textContent } : null; })()`);
			t.log("card:", JSON.stringify(card));
			t.check(!card || card.state === "saved", `card: ${JSON.stringify(card)}`);
		});
	} finally {
		await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", null); return true; })()`);
	}
}
