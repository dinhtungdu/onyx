// Faux-provider turns in real Obsidian: tool call, answer, reload survives, stop keeps the partial answer, retry.
const SETUP = `(() => {
  const p = app.plugins.plugins.onyx, { piAi, piDurable, piSchema } = p.test;
  const faux = piAi.fauxProvider({ tokensPerSecond: 8 });
  p.models.setProvider(faux.provider);
  window.__faux = faux;
  window.__toolCalls = [];
  p.alfred.registry.install(piDurable.defineExtension({ name: "e2e-test", tools: [piDurable.defineTool({
    name: "test_echo", description: "Echo text back", parameters: piSchema.obj({ text: piSchema.str() }),
    async execute(args) { window.__toolCalls.push(args.text); return { output: [{ type: "text", text: "echoed " + args.text }] }; },
  })] }));
  return true;
})()`;

const summary = `(async () => {
  const p = app.plugins.plugins.onyx, { piDurable, ctx } = p.test;
  const view = await (await p.alfred.conversation.watch(ctx)).value;
  const text = (e) => JSON.stringify(e.model ?? e.data ?? "");
  return view.entries.map((e) => ({ kind: e.kind, stop: e.model?.[0]?.stopReason, text: text(e).slice(0, 400) }));
})()`;

export default async function (obs, t) {
	await t.step("the plugin loaded, with the models and the database outside the vault", async () => {
		const r = await obs.eval(`({ providers: app.plugins.plugins.onyx.models.getProviders().map(p => p.id), vault: app.vault.adapter.getBasePath() })`);
		t.check(r.providers.length > 30, `only ${r.providers.length} providers`);
		t.check(!r.providers.includes("amazon-bedrock"), "Bedrock must not be registered");
		t.log(`${r.providers.length} providers, no Bedrock`);
		const db = await obs.eval(`(() => { const fs = require("node:fs"), path = require("node:path"); const home = process.env.ONYX_HOME;
		  const inVault = fs.readdirSync(app.vault.adapter.getBasePath(), { recursive: true }).filter((f) => String(f).includes("sqlite"));
		  const files = fs.readdirSync(path.join(home, "vaults"), { recursive: true }).map(String);
		  return { home, inVault, files }; })()`);
		t.check(db.inVault.length === 0, `database files inside the vault: ${db.inVault}`);
		t.check(db.files.some((f) => f.endsWith("alfred.sqlite")), `no alfred.sqlite under ONYX_HOME: ${db.files}`);
		t.log("db under ONYX_HOME:", db.files.join(", "));
	});

	await t.step("faux model calls a test tool, then answers", async () => {
		await obs.eval(SETUP);
		const r = await obs.eval(`(async () => {
		  const p = app.plugins.plugins.onyx, f = window.__faux, { piAi, ctx } = p.test;
		  f.setResponses([piAi.fauxAssistantMessage([piAi.fauxToolCall("test_echo", { text: "onyx" })], { stopReason: "toolUse" }), piAi.fauxAssistantMessage([piAi.fauxText("The tool said: echoed onyx")])]);
		  await p.alfred.setModel({ provider: "faux", modelId: f.getModel().id });
		  const s = await (await p.alfred.send("call the echo tool")).wait(ctx);
		  return { status: s.status, calls: window.__toolCalls };
		})()`);
		t.check(r.status === "done", `submission ${r.status}`);
		t.check(r.calls.join() === "onyx", `tool calls: ${r.calls}`);
	});

	await t.step("disable and enable the plugin: the history is still there", async () => {
		const before = (await obs.eval(summary)).length;
		await obs.eval(`(async () => { await app.plugins.disablePlugin("onyx"); await app.plugins.enablePlugin("onyx"); return true; })()`);
		for (let i = 0; !(await obs.eval("!!app.plugins.plugins.onyx?.alfred")); i++) {
			t.check(i < 40, "plugin did not come back");
			await new Promise((r) => setTimeout(r, 250));
		}
		const after = await obs.eval(summary);
		t.check(after.length === before, `${before} entries before, ${after.length} after`);
		const kinds = after.map((e) => e.kind);
		t.check(kinds.includes("pi.tool-result"), "tool result missing");
		t.check(after.at(-1).text.includes("The tool said: echoed onyx"), "final answer missing");
		t.log("entries after reload:", kinds.join(" "));
		await obs.eval(`(() => { app.setting.open(); app.setting.openTabById("community-plugins"); return true; })()`);
		await new Promise((r) => setTimeout(r, 1000));
		await obs.tab("t2"); // Settings opens in its own window
		await obs.screenshot("01-plugin-loaded");
		await obs.tab("t1");
		await obs.eval(`(() => { app.setting.close(); return true; })()`);
	});

	await t.step("stop mid-stream keeps the partial answer as aborted; retry continues", async () => {
		await obs.eval(SETUP);
		const r = await obs.eval(`(async () => {
		  const p = app.plugins.plugins.onyx, f = window.__faux, { piAi, ctx } = p.test;
		  const long = Array.from({ length: 40 }, (_, i) => "word" + i).join(" ");
		  f.setResponses([piAi.fauxAssistantMessage([piAi.fauxText(long)])]);
		  await p.alfred.setModel({ provider: "faux", modelId: f.getModel().id });
		  const sub = await p.alfred.send("count slowly");
		  await new Promise((r) => setTimeout(r, 2500));
		  await p.alfred.stop();
		  const settled = await sub.wait(ctx);
		  f.setResponses([piAi.fauxAssistantMessage([piAi.fauxText("resumed fine")])]);
		  const retried = await p.alfred.retry();
		  const done = await retried.wait(ctx);
		  return { settled, retry: done.status };
		})()`);
		t.check(r.settled.status === "unanswered" && r.settled.reason === "aborted", `settled ${JSON.stringify(r.settled)}`);
		t.check(r.retry === "done", `retry ${r.retry}`);
		const entries = await obs.eval(`(async () => {
		  const p = app.plugins.plugins.onyx, { ctx } = p.test;
		  const view = await (await p.alfred.conversation.watch(ctx)).value;
		  return view.entries.filter((e) => e.kind === "pi.assistant").map((e) => ({ stop: e.model?.[0]?.stopReason, text: JSON.stringify(e.model).slice(0, 200) }));
		})()`);
		const aborted = entries.find((e) => e.stop === "aborted");
		t.check(aborted && aborted.text.includes("word0"), `no aborted partial answer: ${JSON.stringify(entries)}`);
		t.log("partial kept:", aborted.text.slice(0, 120));
	});
}
