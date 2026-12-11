// Onyx's web tools in real Obsidian, on desktop (Node fetch) and in mobile mode (requestUrl). A faux model calls each tool;
// the checks read the real tool results and the real files. These scenarios use the public internet: example.com, one
// Wikipedia article, and Exa's free search.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SETUP = `(() => {
  const p = app.plugins.getPlugin('onyx-agent'), { piAi } = p.test;
  const faux = piAi.fauxProvider({ tokensPerSecond: 2000 });
  p.models.setProvider(faux.provider);
  window.__turn = async (name, args) => {
    const p = app.plugins.getPlugin('onyx-agent'), { piAi, ctx } = p.test;
    const results = async () => (await p.chat.conversation.context(ctx)).messages.filter((m) => m.role === "toolResult");
    const before = (await results()).length;
    faux.setResponses([piAi.fauxAssistantMessage([piAi.fauxToolCall(name, args)], { stopReason: "toolUse" }), piAi.fauxAssistantMessage([piAi.fauxText("ok")])]);
    await p.chat.setModel({ provider: "faux", modelId: faux.getModel().id });
    const s = await (await p.chat.send("go")).wait(ctx);
    const out = (await results()).slice(before).map((m) => ({ name: m.toolName, error: !!m.isError, text: m.content.filter((c) => c.type === "text").map((c) => c.text).join("") }));
    return { status: s.status, result: out[0] };
  };
  window.__prompt = async () => {
    const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test;
    const sections = {};
    for (const m of (await p.chat.conversation.context(ctx)).messages) if (m.role === "system") Object.assign(sections, m.sections);
    return sections;
  };
  return true;
})()`;

export default async function (obs, t) {
	const T = async (name, args) => {
		const r = await obs.eval(`window.__turn(${JSON.stringify(name)}, ${JSON.stringify(args)})`);
		t.check(r.status === "done" && r.result, `turn ${name} did not finish: ${JSON.stringify(r)}`);
		return r.result;
	};
	const ok = async (name, args) => {
		const r = await T(name, args);
		t.check(!r.error, `${name} ${JSON.stringify(args)} failed: ${r.text.slice(0, 400)}`);
		return r.text;
	};
	const fails = async (name, args, pattern) => {
		const r = await T(name, args);
		t.check(r.error && pattern.test(r.text), `${name} ${JSON.stringify(args)} should fail with ${pattern}: ${JSON.stringify(r).slice(0, 400)}`);
		return r.text;
	};
	const fileOf = (rel) => join(obs.vault, rel);
	const rawHtml = /<\/?(div|span|script|style|nav|footer)[\s>]/i;

	await obs.eval(SETUP);

	await T("fetch_content", { urls: ["https://example.com"] });
	await t.step("the prompt tells the model to clip with fetch_content and save_as and to link the note", async () => {
		const s = await obs.eval("window.__prompt()");
		t.check(/fetch_content with save_as.*\[\[wiki link\]\]/.test(s["web-conventions"] ?? ""), `web-conventions: ${s["web-conventions"]}`);
	});

	await t.step("fetch_content turns example.com into clean Markdown", async () => {
		const out = await ok("fetch_content", { urls: ["https://example.com"] });
		t.check(out.startsWith("# Example Domain\nhttps://example.com"), `start: ${out.slice(0, 120)}`);
		t.check(out.includes("This domain is for use in documentation examples"), `no text: ${out}`);
		t.check(!rawHtml.test(out), `raw HTML in the result: ${out}`);
		t.log(JSON.stringify(out));
	});

	let article;
	await t.step("fetch_content keeps the main article of a real page and drops the menus", async () => {
		article = await ok("fetch_content", { urls: ["https://en.wikipedia.org/wiki/Markdown"] });
		t.check(article.startsWith("# Markdown"), `start: ${article.slice(0, 200)}`);
		t.check(/lightweight markup language/i.test(article), "the article text is missing");
		t.check(!rawHtml.test(article), `raw HTML in the result: ${(article.match(rawHtml) ?? [])[0]}`);
		t.check(!/Jump to content|Main menu|Toggle the table of contents|Donate|\d+ languages|Alemannisch/i.test(article), "page chrome is in the result");
		t.check(/\]\(https:\/\/en\.wikipedia\.org\/wiki\//.test(article), "links are not absolute");
		t.check(article.length <= 30_500 + 200, `result is ${article.length} characters`);
		t.log(`${article.length} characters; starts: ${JSON.stringify(article.slice(0, 160))}`);
	});

	await t.step("a bad link says which URL failed and why", async () => {
		const a = await fails("fetch_content", { urls: ["not a url"] }, /^# not a url\n\nCould not read this link\. /);
		t.log(JSON.stringify(a));
		const b = await fails("fetch_content", { urls: ["https://example.invalid/page"] }, /^# https:\/\/example\.invalid\/page\n\nCould not read this link\. .*/s);
		t.log(JSON.stringify(b));
		await fails("fetch_content", { urls: ["ftp://example.com/file"] }, /Only http and https/);
		const c = await fails("fetch_content", { urls: ["https://example.com/missing-page"] }, /example\.com\/missing-page\n\nCould not read this link\. HTTP 404/);
		t.log(JSON.stringify(c));
		await fails("fetch_content", { urls: [] }, /at least one link/);
		// One good link and one bad link: the result is not an error, and each part says what happened.
		const mixed = await ok("fetch_content", { urls: ["https://example.com", "https://example.invalid/page"] });
		t.check(mixed.includes("# Example Domain") && mixed.includes("# https://example.invalid/page\n\nCould not read this link."), `mixed: ${mixed.slice(0, 400)}`);
	});

	await t.step("save_as makes a new note with the title and source, and the vault knows it", async () => {
		const out = await ok("fetch_content", { urls: ["https://example.com"], save_as: "Clippings/Example.md" });
		t.check(out.includes("Saved the full text to Clippings/Example.md") && out.includes("[[Clippings/Example]]"), `reply: ${out.slice(-300)}`);
		const body = readFileSync(fileOf("Clippings/Example.md"), "utf8");
		t.check(body.startsWith('---\ntitle: "Example Domain"\nsource: "https://example.com/"\n---\n\n# Example Domain\n'), `note: ${JSON.stringify(body)}`);
		t.check(await obs.eval(`!!app.vault.getFileByPath("Clippings/Example.md")`), "Obsidian does not know the new note");
		// The same call again (the chat may run it again after a restart) succeeds and changes nothing.
		await ok("fetch_content", { urls: ["https://example.com"], save_as: "Clippings/Example.md" });
		t.check(readFileSync(fileOf("Clippings/Example.md"), "utf8") === body, "the note changed");
		// No .md and a deep folder.
		await ok("fetch_content", { urls: ["https://example.com"], save_as: "Clippings/Deep/Example two" });
		t.check(existsSync(fileOf("Clippings/Deep/Example two.md")), "save_as without .md did not make the .md note");
		t.log(JSON.stringify(body));
	});

	await t.step("save_as never replaces a file, leaves the config folder alone and takes one link", async () => {
		const before = readFileSync(fileOf("Small rituals.md"), "utf8");
		const refused = await fails("fetch_content", { urls: ["https://example.com"], save_as: "Small rituals.md" }, /Could not save to Small rituals\.md\. Small rituals\.md already exists, and save_as never replaces a file/);
		t.check(refused.includes("# Example Domain"), "the page text should still be in the reply");
		t.check(readFileSync(fileOf("Small rituals.md"), "utf8") === before, "an existing note was changed");
		// A file that has other text under the same name as a clip is also refused.
		writeFileSync(fileOf("Clippings/Mine.md"), "my own text\n");
		await fails("fetch_content", { urls: ["https://example.com"], save_as: "Clippings/Mine.md" }, /already exists/);
		t.check(readFileSync(fileOf("Clippings/Mine.md"), "utf8") === "my own text\n", "my own note was changed");
		await fails("fetch_content", { urls: ["https://example.com"], save_as: "../outside.md" }, /inside the vault/);
		await fails("fetch_content", { urls: ["https://example.com"], save_as: ".obsidian/clip.md" }, /config folder/);
		t.check(!existsSync(join(obs.root, "outside.md")) && !existsSync(fileOf(".obsidian/clip.md")), "a refused save made a file");
		await fails("fetch_content", { urls: ["https://example.com", "https://example.org"], save_as: "Clippings/Two.md" }, /save_as takes one link/);
		// A page that fails is not saved.
		await fails("fetch_content", { urls: ["https://example.invalid/page"], save_as: "Clippings/Bad.md" }, /Could not read this link/);
		t.check(!existsSync(fileOf("Clippings/Bad.md")), "a failed page was saved");
	});

	await t.step("a long page is cut in the reply, and the saved note has all of it", async () => {
		const out = await ok("fetch_content", { urls: ["https://en.wikipedia.org/wiki/Markdown"], save_as: "Clippings/Markdown.md" });
		t.check(/\[Cut at 30000 of \d+ characters\./.test(out), `no cut note: ${out.slice(-300)}`);
		const body = readFileSync(fileOf("Clippings/Markdown.md"), "utf8");
		t.check(body.length > 30_000 && body.startsWith('---\ntitle: "Markdown'), `note is ${body.length} characters`);
		await obs.screenshot(`09-web-clip-${obs.mobile ? "mobile" : "desktop"}`);
	});

	await t.step("web_search finds pages with Exa (or DuckDuckGo if Exa fails)", async () => {
		const out = await ok("web_search", { queries: ["obsidian htmlToMarkdown function"], numResults: 3 });
		t.check(/^## obsidian htmlToMarkdown function \((Exa|DuckDuckGo)\)\n\n1\. .+\n   https?:\/\/\S+/.test(out), `search output: ${out.slice(0, 400)}`);
		t.log(out.slice(0, 300).replace(/\n/g, " | "));
		await fails("web_search", { queries: ["  "] }, /at least one search query/);
	});

	await t.step("DuckDuckGo's page is read too (the fallback)", async () => {
		let results;
		try {
			results = await obs.eval(`app.plugins.getPlugin('onyx-agent').test.webSearch.searchDuckDuckGo("obsidian markdown notes", 3)`);
		} catch (error) {
			// DuckDuckGo often answers this machine with a bot check. That is its mood, not a bug here; the parser is covered offline.
			if (/DuckDuckGo asked for a bot check/.test(String(error?.message ?? error))) return t.log("skipped: DuckDuckGo bot check");
			throw error;
		}
		t.check(results.length >= 1 && results.every((r) => /^https?:\/\//.test(r.url) && !r.url.includes("duckduckgo.com") && r.title), `ddg results: ${JSON.stringify(results)}`);
		t.log(JSON.stringify(results[0]));
	});

	// A live Copilot model clips an article. Same auth rules as 03-live-copilot.mjs: only the `github-copilot` entry of
	// ~/.pi/agent/auth.json, written only to this test vault's local storage and removed afterwards. Skip with ONYX_E2E_LIVE=0.
	if (process.env.ONYX_E2E_LIVE === "0") return t.log("live step skipped (ONYX_E2E_LIVE=0)");
	let entry;
	try {
		entry = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"))["github-copilot"];
	} catch {}
	if (!entry) return t.log("live step skipped: no github-copilot entry in ~/.pi/agent/auth.json");
	await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", { "github-copilot": ${JSON.stringify(entry)} }); return true; })()`);
	try {
		await t.step("a Copilot model clips an article into a note and links it", async () => {
			const r = await obs.eval(`(async () => {
			  const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test;
			  await p.models.refresh({ providers: ["github-copilot"] }).catch(() => {});
			  const avail = await p.models.getAvailable("github-copilot");
			  const cheap = avail.find((m) => m.id === "claude-haiku-4.5") ?? avail.find((m) => /haiku/i.test(m.id)) ?? avail[0];
			  if (!cheap) return { error: "no available github-copilot model" };
			  await p.chat.setModel({ provider: "github-copilot", modelId: cheap.id });
			  const ask = "Clip https://en.wikipedia.org/wiki/Zettelkasten into a new note in the Clippings folder. Then link the note at the end of the Small rituals note.";
			  const s = await (await p.chat.send(ask)).wait(ctx);
			  const view = await p.chat.conversation.context(ctx);
			  const calls = view.messages.filter((m) => m.role === "assistant").flatMap((m) => m.content.filter((c) => c.type === "toolCall").map((c) => c.name + " " + JSON.stringify(c.arguments).slice(0, 200)));
			  const last = view.messages.filter((m) => m.role === "assistant").at(-1);
			  return { model: cheap.id, status: s.status, calls, answer: last.content.filter((c) => c.type === "text").map((c) => c.text).join("") };
			})()`);
			t.check(!r.error, r.error);
			t.log("model:", r.model);
			for (const call of r.calls) t.log("tool call:", call);
			t.log("answer:", JSON.stringify(r.answer));
			t.check(r.status === "done", `submission ${r.status}`);
			t.check(r.calls.some((c) => c.startsWith("fetch_content") && c.includes("save_as")), `no fetch_content call with save_as: ${r.calls.join(" | ")}`);
			const where = (await obs.eval(`app.vault.getMarkdownFiles().map((f) => f.path).filter((p) => p.startsWith("Clippings/") && !/^Clippings\\/(Example|Deep|Mine|Markdown)/.test(p))`))[0];
			t.check(where, `no clipped note in Clippings/: ${r.calls.join(" | ")}`);
			const body = readFileSync(join(obs.vault, where), "utf8");
			t.log("note:", where, `${body.length} characters`, JSON.stringify(body.slice(0, 200)));
			t.check(/^---\ntitle: ".*Zettelkasten.*"\nsource: "https:\/\/en\.wikipedia\.org\/wiki\/Zettelkasten"\n---\n/.test(body) && body.length > 5000 && !rawHtml.test(body), "the note is not the clipped article");
			const name = where.replace(/\.md$/, "");
			const link = new RegExp(`\\[\\[(Clippings/)?${name.replace(/^Clippings\//, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\|[^\\]]*)?\\]\\]`);
			const rituals = readFileSync(join(obs.vault, "Small rituals.md"), "utf8");
			t.check(link.test(rituals), `Small rituals.md has no link to ${name}:\n${rituals.slice(-300)}`);
			t.check(link.test(r.answer), "the chat answer has no [[wiki link]] to the note");
			await obs.eval(`(async () => { const f = app.vault.getFileByPath(${JSON.stringify(where)}); await app.workspace.getLeaf("tab").openFile(f); return true; })()`);
			await new Promise((r) => setTimeout(r, 1200));
			await obs.screenshot(`09-live-web-clip-${obs.mobile ? "mobile" : "desktop"}`);
		});
	} finally {
		await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", null); return true; })()`);
	}
}
