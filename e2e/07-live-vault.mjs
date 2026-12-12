// A live Copilot model uses the vault tools: it creates a note and links it from another note. Same auth rules as
// 03-live-copilot.mjs: only the `github-copilot` entry of ~/.pi/agent/auth.json, written only to the test vault's local
// storage and removed afterwards. Skip with ONYX_E2E_LIVE=0.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
		await t.step("a Copilot model creates a note and links it from another note", async () => {
			const r = await obs.eval(`(async () => {
			  const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test;
			  await p.models.refresh({ providers: ["github-copilot"] }).catch(() => {});
			  const avail = await p.models.getAvailable("github-copilot");
			  const cheap = avail.find((m) => /haiku/i.test(m.id)) ?? avail.find((m) => /mini|flash|nano/i.test(m.id)) ?? avail[0];
			  if (!cheap) return { error: "no available github-copilot model" };
			  await p.chat.setModel({ provider: "github-copilot", modelId: cheap.id });
			  const ask = "Create a note called Evening wind-down in a new folder called Rituals with three short bullet points for winding down in the evening. Then add a link to it at the end of the Small rituals note.";
			  const s = await (await p.chat.send(ask)).wait(ctx);
			  const view = await p.chat.conversation.context(ctx);
			  const calls = view.messages.filter((m) => m.role === "assistant").flatMap((m) => m.content.filter((c) => c.type === "toolCall").map((c) => c.name + " " + JSON.stringify(c.arguments).slice(0, 160)));
			  const last = view.messages.filter((m) => m.role === "assistant").at(-1);
			  return { model: cheap.id, status: s.status, calls, answer: last.content.filter((c) => c.type === "text").map((c) => c.text).join("") };
			})()`);
			t.check(!r.error, r.error);
			t.log("model:", r.model);
			for (const call of r.calls) t.log("tool call:", call);
			t.log("answer:", JSON.stringify(r.answer));
			t.check(r.status === "done", `submission ${r.status}`);
			const where = ["Rituals/Evening wind-down.md", "Evening wind-down.md"].find((p) => existsSync(join(obs.vault, p)));
			t.check(where, `the note was not created; calls: ${r.calls.join(" | ")}`);
			const note = join(obs.vault, where);
			t.log("created:", where);
			t.log("note:", JSON.stringify(readFileSync(note, "utf8")));
			const rituals = readFileSync(join(obs.vault, "Small rituals.md"), "utf8");
			t.check(/\[\[(Rituals\/)?Evening wind-down(\|[^\]]*)?\]\]/.test(rituals), `Small rituals.md has no link to the note:\n${rituals}`);
			t.log("Small rituals.md ends with:", JSON.stringify(rituals.slice(-120)));
			t.check(/\[\[(Rituals\/)?Evening wind-down(\|[^\]]*)?\]\]/.test(r.answer), "the chat answer has no [[wiki link]] to the note");
			await obs.eval(`(async () => { app.workspace.leftSplit.expand(); const f = app.vault.getFileByPath(${JSON.stringify(where)}); await app.workspace.getLeaf("tab").openFile(f); const g = app.vault.getFileByPath("Small rituals.md"); const right = app.workspace.getLeaf("split", "vertical"); await right.openFile(g); const ed = right.view.editor; const end = { line: ed.lastLine(), ch: 0 }; ed.setCursor(end); ed.scrollIntoView({ from: { line: ed.lastLine() - 8, ch: 0 }, to: end }, true); const ex = app.workspace.getLeavesOfType("file-explorer")[0]; if (ex) ex.view.revealInFolder(f); return true; })()`);
			await new Promise((r) => setTimeout(r, 1000));
			await obs.screenshot("07-live-vault");
		});
		await t.step("a Copilot model renames a note and finds notes by tag", async () => {
			await obs.eval(`(() => { app.vault.setConfig("alwaysUpdateLinks", true); return true; })()`);
			const ask = (text) => obs.eval(`(async () => {
			  const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test;
			  const avail = await p.models.getAvailable("github-copilot");
			  const cheap = avail.find((m) => /haiku/i.test(m.id)) ?? avail.find((m) => /mini|flash|nano/i.test(m.id)) ?? avail[0];
			  await p.chat.setModel({ provider: "github-copilot", modelId: cheap.id });
			  const before = (await p.chat.conversation.context(ctx)).messages.length;
			  const s = await (await p.chat.send(${JSON.stringify(text)})).wait(ctx);
			  const messages = (await p.chat.conversation.context(ctx)).messages.slice(before);
			  const calls = messages.filter((m) => m.role === "assistant").flatMap((m) => m.content.filter((c) => c.type === "toolCall").map((c) => c.name + " " + JSON.stringify(c.arguments).slice(0, 160)));
			  const errors = messages.filter((m) => m.role === "toolResult" && m.isError).map((m) => m.content.map((c) => c.text ?? "").join(""));
			  const last = messages.filter((m) => m.role === "assistant").at(-1);
			  return { status: s.status, calls, errors, answer: last.content.filter((c) => c.type === "text").map((c) => c.text).join("") };
			})()`);
			const where = ["Rituals/Evening wind-down.md", "Evening wind-down.md"].find((p) => existsSync(join(obs.vault, p)));
			t.check(where, "the first step's note is missing");
			const renamed = await ask(`Rename the note ${where} to Night routine, in the same folder.`);
			for (const call of renamed.calls) t.log("tool call:", call);
			t.log("answer:", JSON.stringify(renamed.answer));
			t.check(renamed.status === "done" && renamed.calls.some((c) => c.startsWith("move_note")), `no move_note call: ${renamed.calls}`);
			const folder = where.includes("/") ? where.slice(0, where.lastIndexOf("/") + 1) : "";
			t.check(existsSync(join(obs.vault, `${folder}Night routine.md`)) && !existsSync(join(obs.vault, where)), "the note was not renamed");
			const rituals = readFileSync(join(obs.vault, "Small rituals.md"), "utf8");
			t.check(/\[\[(Rituals\/)?Night routine(\|[^\]]*)?\]\]/.test(rituals) && !rituals.includes("Evening wind-down"), `Small rituals.md was not updated:\n${rituals.slice(-200)}`);
			const tagged = await ask("Which notes are tagged #ideas? List their names.");
			for (const call of tagged.calls) t.log("tool call:", call);
			t.log("answer:", JSON.stringify(tagged.answer));
			t.check(tagged.status === "done" && tagged.calls.some((c) => c.startsWith("find_by_tag") || c.startsWith("note_info")), `no tag tool call: ${tagged.calls}`);
			t.check(/someday/i.test(tagged.answer) && /paying attention/i.test(tagged.answer), "the answer misses the tagged notes");
		});
	} finally {
		await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", null); return true; })()`);
	}
}
