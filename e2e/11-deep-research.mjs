// Deep research in real Obsidian, with no internet: a faux model answers the planner, the reader and the writer by what
// each prompt says, a stub search returns links to a local web server, and the real page reader reads those pages.
// Checked in the DOM and in the vault: the toggle and its chip, the card while it runs and when it is done, the note under
// Research/ with its Sources list, a second run on the same title (never replaces a note), the page limit, Stop (a page that
// never answers must not hold it up, as with Android's requestUrl) and a plugin reload in the middle of a run (the steps
// already done are not run again). Runs in desktop and mobile mode.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = ".workspace-leaf-content[data-type='onyx-chat']";
const CARD = ".onyx-research";

const SETUP = (base) => `(() => {
  const p = app.plugins.getPlugin('onyx-agent'), { piAi } = p.test;
  const faux = piAi.fauxProvider({ models: [{ id: "scout", name: "Scout" }] });
  window.__onyxFaux = faux; // a reloaded plugin gets it back before the chat resumes
  p.models.setProvider(faux.provider);
  app.workspace.trigger("onyx:providers-changed");
  const rs = window.__rs = { base: ${JSON.stringify(base)}, calls: { chat: 0, plan: 0, extract: 0, report: 0 }, perQuery: 2, q: 0, holdFirst: false, gate: undefined, open: undefined };
  rs.hold = () => { rs.holdFirst = true; rs.gate = new Promise((r) => (rs.open = r)); };
  const first = (m) => (typeof m.content === "string" ? m.content : (m.content[0]?.text ?? ""));
  const msg = (...a) => piAi.fauxAssistantMessage(...a);
  const json = (value) => msg([piAi.fauxText(JSON.stringify(value))]);
  const dispatch = async (context) => {
    const last = context.messages.at(-1);
    if (last.role === "toolResult") {
      rs.calls.chat++;
      const saved = first(last).match(/Saved the report to (Research\\/.+?)\\.md:/);
      return msg([piAi.fauxText(saved ? "Saved: [[" + saved[1] + "]]" : "The research did not finish.")]);
    }
    const body = first(last);
    if (body.startsWith("Deep research:")) {
      rs.calls.chat++;
      return msg([piAi.fauxToolCall("deep_research", { topic: body.slice("Deep research:".length).trim() })], { stopReason: "toolUse" });
    }
    if (body.startsWith("Plan web research")) {
      rs.calls.plan++;
      const count = Number(body.match(/at most (\\d+) search queries/)[1]);
      const request = body.match(/<request>([\\s\\S]*?)<\\/request>/)[1];
      const queries = Array.from({ length: count }, () => ({ query: (request.includes("slow") ? "slow " : "") + "q" + ++rs.q, goal: "goal " + rs.q }));
      return json({ title: request.startsWith("Earlier research goal") ? "ignored" : request + " report", queries });
    }
    if (body.startsWith("These pages came from")) {
      rs.calls.extract++;
      const pages = (body.match(/<page number=/g) ?? []).length;
      const query = body.match(/<query>(.*?)<\\/query>/)[1];
      return json({ findings: [{ text: "Finding one about " + query + ".", pages: [1] }, { text: "Finding two about " + query + ".", pages: [pages, 99] }], followUps: ["Follow up A of " + query, "Follow up B of " + query] });
    }
    if (body.startsWith("Write a research report")) {
      rs.calls.report++;
      if (rs.holdFirst) {
        rs.holdFirst = false;
        await rs.gate;
      }
      return msg([piAi.fauxText("# A title the note drops\\n\\n## Summary\\nBees beat their wings very fast [1][2]. A claim from a source that does not exist [99].\\n\\n## Details\\nMore detail [3], with a link [1](https://x.test).\\n\\n## Sources\\n1. [Invented](https://invented.example)\\n")]);
    }
    throw new Error("the stub model got a prompt it does not know: " + body.slice(0, 80));
  };
  rs.script = () => faux.setResponses(Array.from({ length: 200 }, () => dispatch));
  window.__onyxResearch = { search: async (query, count) => ({ provider: "stub", results: Array.from({ length: Math.min(count, rs.perQuery) }, (_, i) => ({ title: "Source " + query + " " + i, url: rs.base + (query.startsWith("slow") ? "/slow/" : "/page/") + encodeURIComponent(query + " " + i), snippet: "snippet" })) }) };
  return true;
})()`;

export default async function (obs, t) {
	const mobile = obs.mobile;
	const dom = (js) => obs.eval(`(() => { const root = document.querySelector(${JSON.stringify(VIEW)}); return ${js}; })()`);
	const waitFor = async (js, what, ms = 30000) => {
		for (const start = Date.now(); ; await sleep(200)) {
			if (await dom(js).catch(() => false)) return;
			t.check(Date.now() - start < ms, `timed out waiting for ${what}`);
		}
	};
	const ensureDrawer = async () => {
		if (!mobile || !(await obs.eval(`app.workspace.rightSplit.collapsed`))) return;
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		await sleep(800);
	};
	const shot = async (name) => {
		await sleep(250);
		if (mobile) return void (await obs.screenshot(`research-${name}`));
		await run("agent-browser", ["--session", `onyx-${obs.port}`, "--cdp", String(obs.port), "screenshot", VIEW, join(obs.shots, `research-${name}.png`)]);
	};
	const type = (text) => dom(`(() => { const i = root.querySelector(".onyx-chat-input"); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event("input")); return true; })()`);
	const clickSend = () => dom(`(() => { root.querySelector(".onyx-chat-send").click(); return true; })()`);
	const toggle = () => dom(`(() => { root.querySelector(".onyx-chat-research").click(); return true; })()`);
	const rs = () => obs.eval(`window.__rs.calls`);
	const researchFiles = () => obs.eval(`app.vault.getFiles().map((f) => f.path).filter((p) => p.startsWith("Research/")).sort()`);
	const cardState = (n) => `(() => { const c = [...root.querySelectorAll("${CARD}")].at(${n ?? -1}); return c?.dataset.state; })()`;
	const note = (path) => readFileSync(join(obs.vault, path), "utf8");
	const reload = async () => {
		await obs.eval(`(async () => { await app.plugins.disablePlugin("onyx-agent"); await app.plugins.enablePlugin("onyx-agent"); return true; })()`);
		for (let i = 0; !(await obs.eval("!!app.plugins.getPlugin('onyx-agent')?.chat")); i++) {
			t.check(i < 40, "plugin did not come back");
			await sleep(250);
		}
		await ensureDrawer();
	};
	/** Sends a message the way a user does and waits until the newest card has ended. */
	const research = async (text, { useToggle = false, hold = false } = {}) => {
		if (hold) await obs.eval(`(() => { window.__rs.hold(); return true; })()`);
		await obs.eval(`(() => { window.__rs.script(); return true; })()`);
		if (useToggle) await toggle();
		const known = await cardCount();
		await type(text);
		await clickSend();
		return known;
	};
	const cardCount = () => dom(`root.querySelectorAll("${CARD}").length`);
	/** Waits for the card of the run just sent (a new one after `known` cards) to end, and returns how it ended. */
	const endState = async (known) => {
		try {
			await waitFor(`root.querySelectorAll("${CARD}").length > ${known} && (${cardState()}) !== "running"`, "the card to end");
		} catch (error) {
			const where = await dom(`({ cards: root.querySelectorAll("${CARD}").length, last: [...root.querySelectorAll("${CARD}")].at(-1)?.innerText, calls: window.__rs.calls, notice: root.querySelector(".onyx-chat-notice-text")?.textContent })`);
			throw new Error(`${error.message}: ${JSON.stringify(where)}`);
		}
		return dom(cardState());
	};

	// A tiny web server for the pages the stub search returns. `/slow/...` never answers.
	const hits = { page: [], slow: 0 };
	const stuck = [];
	const sockets = new Set();
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
		if (path.startsWith("/slow/")) return void (hits.slow++, stuck.push(res)); // never answers
		hits.page.push(path);
		const name = path.replace("/page/", "");
		setTimeout(() => {
			res.setHeader("content-type", "text/html");
			res.end(`<!doctype html><html><head><title>Page ${name}</title></head><body><nav>menu</nav><article><h1>${name}</h1><p>${"Bees beat their wings about two hundred times a second. ".repeat(12)}</p></article></body></html>`);
		}, 80);
	});
	server.on("connection", (s) => {
		sockets.add(s);
		s.on("close", () => sockets.delete(s));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;

	try {
		await t.step("set up: a stub model, a stub search and a local web server; open Onyx", async () => {
			await obs.eval(`(() => { app.workspace.detachLeavesOfType("markdown"); return true; })()`); // an open note would show as a chip
			await obs.eval(SETUP(base));
			await obs.eval(`(async () => { const p = app.plugins.getPlugin('onyx-agent'); await p.chat.setModel({ provider: "faux", modelId: "scout" }); return true; })()`);
			await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
			await waitFor(`root && root.querySelector(".onyx-chat-connect")?.style.display === "none" && root.querySelector(".onyx-chat-research")`, "the chat");
		});

		await t.step("the toggle: a 36 px telescope like the paperclip; on, it shows a removable chip", async () => {
			const off = await dom(`(() => { const a = root.querySelector(".onyx-chat-research"), b = root.querySelector(".onyx-chat-clip"), ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(), box = root.querySelector(".onyx-chat-composer").getBoundingClientRect();
			  return { size: [Math.round(ra.width), Math.round(ra.height)], icon: Math.round(a.querySelector("svg").getBoundingClientRect().width), telescope: a.querySelector("svg").classList.contains("lucide-telescope"), color: getComputedStyle(a).color === getComputedStyle(b).color, next: Math.round(ra.left - rb.right), pressed: a.getAttribute("aria-pressed"), label: a.getAttribute("aria-label"), tray: root.querySelector(".onyx-chat-tray").style.display, height: Math.round(box.height), sideways: document.documentElement.scrollWidth > window.innerWidth }; })()`);
			t.check(off.size[0] === 36 && off.size[1] === 36 && off.icon === 16 && off.telescope && off.color && off.next === 0 && off.pressed === "false" && off.label === "Deep research" && off.tray === "none" && !off.sideways, `toggle off: ${JSON.stringify(off)}`);
			t.check(off.height <= 110, `the empty box is ${off.height} px tall`);
			await toggle();
			const on = await dom(`({ pressed: root.querySelector(".onyx-chat-research").getAttribute("aria-pressed"), chips: [...root.querySelectorAll(".onyx-chat-tray .onyx-chat-chip-name")].map((c) => c.textContent), tray: root.querySelector(".onyx-chat-tray").style.display !== "none", height: Math.round(root.querySelector(".onyx-chat-composer").getBoundingClientRect().height), sends: root.querySelector(".onyx-chat-send").style.display })`);
			t.check(on.pressed === "true" && on.chips.join() === "Deep research" && on.tray && on.height <= 110, `toggle on: ${JSON.stringify(on)}`);
			await shot("01-toggle-on");
			await dom(`(() => { root.querySelector(".onyx-chat-tray .onyx-chat-chip-remove").click(); return true; })()`);
			const removed = await dom(`({ pressed: root.querySelector(".onyx-chat-research").getAttribute("aria-pressed"), chips: root.querySelectorAll(".onyx-chat-tray .onyx-chat-chip").length })`);
			t.check(removed.pressed === "false" && removed.chips === 0, `the chip's x did not turn it off: ${JSON.stringify(removed)}`);
		});

		await t.step("a full run: the card shows the live steps, the note has a cited Sources list, the reply link opens it", async () => {
			await obs.eval(`(() => { window.__rs.perQuery = 2; return true; })()`);
			const known1 = await research("bee flight", { useToggle: true, hold: true });
			await waitFor(`root.querySelector(".onyx-chat-user-text")?.textContent === "Deep research: bee flight"`, "the user's message");
			const toggled = await dom(`({ pressed: root.querySelector(".onyx-chat-research").getAttribute("aria-pressed"), chips: root.querySelectorAll(".onyx-chat-tray .onyx-chat-chip").length })`);
			t.check(toggled.pressed === "false" && toggled.chips === 0, `the toggle stays on after sending: ${JSON.stringify(toggled)}`);
			// The writer is held, so the card stays on "Writing the report" for the checks and the shots.
			await waitFor(`root.querySelector("${CARD} .onyx-research-step")?.textContent.startsWith("Writing the report")`, "the writing step");
			const running = await dom(`(() => { const c = root.querySelector("${CARD}"), q = (s) => c.querySelector(s), shown = (s) => q(s).style.display !== "none", r = c.getBoundingClientRect(), v = root.querySelector(".onyx-chat-scroll").getBoundingClientRect();
			  return { state: c.dataset.state, title: q(".onyx-research-title").textContent, step: q(".onyx-research-step").textContent, count: q(".onyx-research-count").textContent, time: q(".onyx-research-time").textContent, fill: q(".onyx-research-fill").style.width, bar: shown(".onyx-research-bar"), stop: [...c.querySelectorAll("button")].filter((b) => b.style.display !== "none").map((b) => b.textContent), ended: shown(".onyx-research-ended"), inside: r.left >= v.left && r.right <= v.right, sideways: document.documentElement.scrollWidth > window.innerWidth, calls: window.__rs.calls }; })()`);
			t.check(running.state === "running" && running.title === "bee flight report" && running.step === "Writing the report from 18 sources", `running card: ${JSON.stringify(running)}`);
			t.check(running.count === "18 of 24 sources · 9 of 9 searches" && running.fill === "75%" && running.bar && running.stop.join() === "Stop" && !running.ended && running.inside && !running.sideways, `running card: ${JSON.stringify(running)}`);
			t.check(/^\d+:\d\d \/ 5:00$/.test(running.time), `elapsed time: ${running.time}`);
			// One planner call, three readers, three follow-up planners, six readers: the writer has not answered yet.
			t.check(running.calls.plan === 4 && running.calls.extract === 9 && running.calls.report === 1, `model calls so far: ${JSON.stringify(running.calls)}`);
			await shot("02-running");
			await obs.eval(`(() => { document.body.classList.replace("theme-light", "theme-dark"); return true; })()`);
			await shot("03-running-dark");
			await obs.eval(`(() => { document.body.classList.replace("theme-dark", "theme-light"); window.__rs.open(); return true; })()`);
			t.check((await endState(known1)) === "saved", `the run ended as ${await dom(cardState())}`);
			await waitFor(`root.querySelector(".onyx-chat-answer")?.textContent.includes("Saved:")`, "the reply");
			const done = await dom(`(() => { const c = root.querySelector("${CARD}"), q = (s) => c.querySelector(s), shown = (s) => q(s).style.display !== "none"; return { ended: q(".onyx-research-ended").textContent, time: q(".onyx-research-time").textContent, buttons: [...c.querySelectorAll("button")].filter((b) => b.style.display !== "none").map((b) => b.textContent), step: shown(".onyx-research-step"), bar: shown(".onyx-research-bar"), count: shown(".onyx-research-count"), link: root.querySelector(".onyx-chat-answer a.internal-link")?.getAttribute("data-href"), calls: window.__rs.calls }; })()`);
			t.check(done.ended === "18 sources · 3 cited\nSaved to Research/bee flight report.md" && done.buttons.join() === "Open note" && !done.step && !done.bar && !done.count, `done card: ${JSON.stringify(done)}`);
			t.check(/^\d+:\d\d$/.test(done.time) && done.link === "Research/bee flight report", `done card: ${JSON.stringify(done)}`);
			t.check(done.calls.plan === 4 && done.calls.extract === 9 && done.calls.report === 1 && done.calls.chat === 2, `model calls: ${JSON.stringify(done.calls)}`);
			await shot("04-done");

			// The note.
			const body = note("Research/bee flight report.md");
			t.check(body.startsWith("> Deep research · ") && body.includes("> Limits: 3 queries per round, 2 rounds, 24 pages, 5 minutes  \n> Asked: bee flight\n\n## Summary\nBees beat their wings very fast \\[1\\]\\[2\\]. A claim from a source that does not exist .\n"), `note start: ${JSON.stringify(body.slice(0, 420))}`);
			t.check(!body.includes("A title the note drops") && !body.includes("invented.example") && !body.includes("[99]") && body.includes("[1](https://x.test)"), "the note kept the model's title or Sources list, or dropped a real link");
			const list = body.split("## Sources\n\n")[1].trim().split("\n");
			t.check(list.length === 18 && list[0].startsWith("1. [Page q1 0](http://127.0.0.1:") && list.every((l, i) => l.startsWith(`${i + 1}. [Page q`)), `sources: ${list.length}, first ${list[0]}`);
			t.check(new Set(list.map((l) => l.match(/\((.*)\)$/)[1])).size === 18, "a source is listed twice");
			t.check(await obs.eval(`!!app.vault.getFileByPath("Research/bee flight report.md")`), "Obsidian does not know the note");
			t.log("note:", JSON.stringify(body.slice(0, 300)));

			// The reply's link opens the note (tapping it in the chat).
			await dom(`(() => { root.querySelector(".onyx-chat-answer a.internal-link").click(); return true; })()`);
			await sleep(800);
			t.check((await obs.eval(`app.workspace.getActiveFile()?.path`)) === "Research/bee flight report.md", "the reply's link did not open the note");
			// Every citation looks the same, as plain [n], in reading view and in live preview. (Obsidian's live preview shows a bare [n] as a link, the first one on a line only.)
			const view = (mode) => obs.eval(`(async () => {
			  const leaf = app.workspace.getLeavesOfType("markdown")[0];
			  await leaf.setViewState({ type: "markdown", state: { file: "Research/bee flight report.md", mode: ${JSON.stringify(mode === "reading" ? "preview" : "source")}, source: false } });
			  await new Promise((r) => setTimeout(r, 1000));
			  const el = leaf.view.containerEl;
			  const line = [...el.querySelectorAll(${JSON.stringify(mode === "reading" ? ".markdown-preview-sizer p" : ".cm-line")})].find((e) => e.textContent.includes("beat their wings"));
			  const own = [...line.childNodes].filter((n) => !(n.nodeName === "IMG" || n.classList?.contains("cm-widgetBuffer")));
			  return { text: own.map((n) => n.textContent).join(""), links: line.querySelectorAll("a, .cm-link, .cm-hmd-barelink").length, spans: own.filter((n) => n.nodeType === 1).length };
			})()`);
			for (const mode of ["reading", "live preview"]) {
				const v = await view(mode);
				t.check(v.text === "Bees beat their wings very fast [1][2]. A claim from a source that does not exist ." && v.links === 0, `the Summary in ${mode}: ${JSON.stringify(v)}`);
				t.log(`Summary in ${mode}: ${JSON.stringify(v.text)}, ${v.links} links`);
				await sleep(300);
				await obs.screenshot(`research-05-note-${mode === "reading" ? "reading" : "live-preview"}`);
			}
			await obs.eval(`(() => { app.workspace.detachLeavesOfType("markdown"); return true; })()`);
			await ensureDrawer();
			await shot("06-reply-link");
			// The card's Open note button opens it too.
			await dom(`(() => { [...root.querySelector("${CARD}").querySelectorAll("button")].find((b) => b.textContent === "Open note").click(); return true; })()`);
			await sleep(800);
			t.check((await obs.eval(`app.workspace.getActiveFile()?.path`)) === "Research/bee flight report.md", "Open note did not open the note");
			await obs.eval(`(() => { app.workspace.detachLeavesOfType("markdown"); return true; })()`);
			await ensureDrawer();
		});

		await t.step("the same title again makes \"<title> 2.md\" and \"3.md\" and leaves the first note alone", async () => {
			const first = note("Research/bee flight report.md");
			// Typing the prefix works without the toggle, and the toggle does not double it.
			const k2 = await research("Deep research: bee flight");
			t.check((await endState(k2)) === "saved", "second run did not save");
			const k3 = await research("bee flight", { useToggle: true });
			t.check((await endState(k3)) === "saved", "third run did not save");
			t.check((await researchFiles()).join("|") === "Research/bee flight report 2.md|Research/bee flight report 3.md|Research/bee flight report.md", `files: ${await researchFiles()}`);
			t.check(note("Research/bee flight report.md") === first, "the first note changed");
			t.check(note("Research/bee flight report 2.md").includes("## Sources") && note("Research/bee flight report 3.md").includes("## Sources"), "a later note has no Sources");
			const users = await dom(`[...root.querySelectorAll(".onyx-chat-user-text")].map((e) => e.textContent)`);
			t.check(users.slice(-2).join("|") === "Deep research: bee flight|Deep research: bee flight", `the messages: ${users}`);
			const answers = await dom(`[...root.querySelectorAll(".onyx-chat-answer")].map((e) => e.textContent).slice(-2)`);
			t.check(answers[0].includes("Research/bee flight report 2") && answers[1].includes("Research/bee flight report 3"), `answers: ${answers}`);
		});

		await t.step("the page limit holds: 24 pages are read, no more, and the note says so", async () => {
			await obs.eval(`(() => { window.__rs.perQuery = 6; return true; })()`);
			const before = hits.page.length;
			const k4 = await research("Deep research: cap test");
			t.check((await endState(k4)) === "saved", "the capped run did not save");
			const read = hits.page.length - before;
			const body = note("Research/cap test report.md");
			const sources = body.split("## Sources\n\n")[1].trim().split("\n").length;
			t.check(read === 24 && sources === 24, `read ${read} pages, listed ${sources} sources`);
			const ended = await dom(`[...root.querySelectorAll("${CARD} .onyx-research-ended")].at(-1).textContent`);
			t.check(body.includes("5 minutes · stopped at the page limit  \n"), `note: ${body.slice(0, 300)}`);
			t.check(ended.startsWith("24 sources · ") && ended.includes("stopped at the page limit") && ended.endsWith("Saved to Research/cap test report.md"), `ended: ${ended}`);
			await obs.eval(`(() => { window.__rs.perQuery = 2; return true; })()`);
		});

		await t.step("when the name check fails, nothing is saved and the report text comes back", async () => {
			const files = await researchFiles();
			// Only the tool's check for this one name fails; the write tool and Obsidian are not affected.
			await obs.eval(`(() => { const a = app.vault.adapter, real = a.exists.bind(a); a.exists = (p) => (p.startsWith("Research/unsafe") ? Promise.reject(new Error("disk unavailable")) : real(p)); return true; })()`);
			try {
				const k = await research("Deep research: unsafe test");
				t.check((await endState(k)) === "failed", "the run did not end as failed");
			} finally {
				await obs.eval(`(() => { delete app.vault.adapter.exists; return true; })()`);
			}
			t.check((await researchFiles()).join("|") === files.join("|"), `a note was saved: ${await researchFiles()}`);
			const out = await obs.eval(`(async () => { const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test; const r = (await p.chat.conversation.context(ctx)).messages.filter((m) => m.role === "toolResult").at(-1); return { error: r.isError, text: r.content.map((c) => c.text ?? "").join("") }; })()`);
			t.check(out.error && out.text.startsWith("The report is written, but the chat could not check which note names are free (disk unavailable), so nothing was saved.\n\n> Deep research") && out.text.includes("## Sources"), `tool result: ${out.text.slice(0, 300)}`);
			const ended = await dom(`[...root.querySelectorAll("${CARD} .onyx-research-ended")].at(-1).textContent`);
			t.check(ended.startsWith("The report is written, but") && !ended.includes("## Sources") && ended.length < 200, `ended: ${ended}`);
		});

		await t.step("Stop ends a run that waits on a page that never answers, at once, and saves nothing", async () => {
			const files = await researchFiles();
			const reports = (await rs()).report;
			await research("Deep research: slow topic");
			await waitFor(`[...root.querySelectorAll("${CARD} .onyx-research-step")].at(-1)?.textContent.startsWith("Reading")`, "the reading step");
			for (const start = Date.now(); hits.slow < 1; await sleep(100)) t.check(Date.now() - start < 10000, "the slow page was never asked for");
			await shot("07-reading");
			const stopAt = Date.now();
			await dom(`(() => { [...root.querySelector("${CARD}[data-state=running]").querySelectorAll("button")].find((b) => b.textContent === "Stop").click(); return true; })()`);
			await waitFor(`(${cardState()}) === "stopped"`, "the card to say stopped", 8000);
			const took = Date.now() - stopAt;
			t.check(took < 4000, `Stop took ${took} ms`);
			const stopped = await dom(`(() => { const c = [...root.querySelectorAll("${CARD}")].at(-1), shown = (s) => c.querySelector(s).style.display !== "none"; return { ended: c.querySelector(".onyx-research-ended").textContent, buttons: [...c.querySelectorAll("button")].filter((b) => b.style.display !== "none").length, bar: shown(".onyx-research-bar"), busy: root.querySelector(".onyx-chat-send").getAttribute("aria-label") === "Stop response" }; })()`);
			t.check(stopped.ended === "Stopped. Nothing was saved." && stopped.buttons === 0 && !stopped.bar && !stopped.busy, `stopped card: ${JSON.stringify(stopped)}`);
			await sleep(1500);
			t.check((await researchFiles()).join("|") === files.join("|"), `a stopped run saved a note: ${await researchFiles()}`);
			t.check((await rs()).report === reports, "the writer was called for a stopped run");
			t.log(`Stop took ${took} ms; the slow page was asked for ${hits.slow} time(s)`);
			// A browser allows 6 connections to one host, and requests that cannot be cancelled still hold theirs. Let them go, so the next run is not queued behind them.
			for (const res of stuck.splice(0)) { res.statusCode = 504; res.end(); }
			await shot("08-stopped");
		});

		await t.step("a plugin reload in the middle of a run resumes it and does not repeat the finished steps", async () => {
			const k5 = await research("Deep research: resume test", { hold: true });
			try {
				await waitFor(`[...root.querySelectorAll("${CARD} .onyx-research-step")].at(-1)?.textContent === "Writing the report from 18 sources"`, "the writing step");
			} catch (error) {
				const where = await dom(`({ cards: root.querySelectorAll("${CARD}").length, last: [...root.querySelectorAll("${CARD}")].at(-1)?.innerText, calls: window.__rs.calls, notice: root.querySelector(".onyx-chat-notice-text")?.textContent })`);
				throw new Error(`${error.message}: ${JSON.stringify(where)} server saw ${hits.page.length} pages, ${hits.slow} slow, ${stuck.length} held, ${sockets.size} sockets; last ${hits.page.slice(-3)}`);
			}
			const held = await rs();
			t.check(held.plan >= 4 && held.extract >= 9, `calls before the reload: ${JSON.stringify(held)}`);
			await reload(); // the writer's first call is still waiting; the run is cut off
			for (const start = Date.now(); !(await obs.eval(`!!app.vault.getFileByPath("Research/resume test report.md")`)); await sleep(250)) t.check(Date.now() - start < 40000, "the resumed run never saved its note");
			t.check((await endState(k5)) === "saved", "the resumed run did not end as saved");
			const after = await rs();
			// Nothing but the writer ran again.
			t.check(after.plan === held.plan && after.extract === held.extract && after.report === held.report + 1, `calls: ${JSON.stringify(held)} then ${JSON.stringify(after)}`);
			t.check((await researchFiles()).filter((p) => p.startsWith("Research/resume test")).join() === "Research/resume test report.md", `files: ${await researchFiles()}`);
			const body = note("Research/resume test report.md");
			t.check(body.split("## Sources\n\n")[1].trim().split("\n").length === 18, "the resumed note has the wrong sources");
			const ended = await dom(`[...root.querySelectorAll("${CARD} .onyx-research-ended")].at(-1).textContent`);
			t.check(ended.startsWith("18 sources · 3 cited"), `ended: ${ended}`);
			t.log(`calls before the reload ${JSON.stringify(held)}, after ${JSON.stringify(after)}`);
		});
	} finally {
		await obs.eval(`(() => { delete window.__onyxFaux; delete window.__onyxResearch; delete window.__rs; document.body.classList.replace("theme-dark", "theme-light"); return true; })()`);
		for (const s of sockets) s.destroy();
		server.close();
	}
}
