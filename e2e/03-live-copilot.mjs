// A live answer from GitHub Copilot through the plugin. Reads only the `github-copilot` entry of ~/.pi/agent/auth.json
// (Copilot's refresh does not rotate the GitHub token, so Tung's pi CLI is unaffected), writes it only to the temp
// ONYX_HOME, and deletes it afterwards. Skip with ONYX_E2E_LIVE=0.
import { readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export default async function (obs, t) {
	if (process.env.ONYX_E2E_LIVE === "0") return t.log("skipped (ONYX_E2E_LIVE=0)");
	let entry;
	try {
		entry = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"))["github-copilot"];
	} catch {}
	if (!entry) return t.log("skipped: no github-copilot entry in ~/.pi/agent/auth.json");
	const file = join(obs.home, "credentials.json");
	writeFileSync(file, JSON.stringify({ "github-copilot": entry }), { mode: 0o600 });
	chmodSync(file, 0o600);
	try {
		await t.step("a cheap Copilot model replies \"onyx\" through the Node fetch", async () => {
			const r = await obs.eval(`(async () => {
			  const p = app.plugins.plugins.onyx, { piAi } = p.test;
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
		await t.step("the same model answers in the durable Alfred chat", async () => {
			const r = await obs.eval(`(async () => {
			  const p = app.plugins.plugins.onyx, { ctx } = p.test;
			  const avail = await p.models.getAvailable("github-copilot");
			  const cheap = avail.find((m) => /mini|haiku|flash|nano/i.test(m.id)) ?? avail[0];
			  await p.alfred.setModel({ provider: "github-copilot", modelId: cheap.id });
			  const s = await (await p.alfred.send("Reply with the single word: onyx")).wait(ctx);
			  const view = await (await p.alfred.conversation.watch(ctx)).value;
			  const last = view.entries.filter((e) => e.kind === "pi.assistant").at(-1);
			  return { status: s.status, text: JSON.stringify(last?.model?.[0]?.content ?? "") };
			})()`);
			t.log("chat answer:", r.text.slice(0, 120));
			t.check(r.status === "done" && /onyx/i.test(r.text), JSON.stringify(r));
		});
	} finally {
		rmSync(file, { force: true });
	}
}
