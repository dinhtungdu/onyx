// Speed on a phone. Runs in mobile mode (ONYX_E2E_MOBILE=1, a 390x844 page) with the CPU slowed 4x through Chrome's
// DevTools, which stands in for a mid-range Android phone. Prints each number and fails when one misses its target:
//   - streaming a 3,000-word answer with code blocks and lists: no long task over 50 ms after the first second,
//     and the main thread busy under 30% of the stream's wall time
//   - typing in a 50-turn chat: no long task over 50 ms
//   - compile and run of main.js under 250 ms (a cap that catches a big jump; it is about 175 ms now)
//   - plugin onload under 50 ms, and the chat usable within 500 ms of the layout being ready
//   - opening the view on a 200-turn chat: first paint under 300 ms
// Outside mobile mode there is no phone layout, so the scenario does nothing.
const RATE = 4;
const TARGET = { evalMs: 250, busy: 0.3, onload: 50, ready: 500, firstPaint: 300 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = ".workspace-leaf-content[data-type='onyx-chat']";

/** Runs in the page: records long tasks, and builds the long answer and the seeded turns. */
const SETUP = `(() => {
  const p = app.plugins.getPlugin('onyx-agent'), { piAi } = p.test;
  if (!window.__perf) {
    window.__perf = { long: [], keys: [] };
    new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__perf.long.push({ start: e.startTime, duration: e.duration }); }).observe({ type: "longtask", buffered: true });
  }
  // A fast model: about 150 tokens a second, in chunks of one to three tokens.
  const faux = piAi.fauxProvider({ tokensPerSecond: 150, tokenSize: { min: 1, max: 3 }, models: [{ id: "perf", name: "Perf" }] });
  // Seeded turns arrive whole, so a long chat is quick to build.
  const quick = piAi.fauxProvider({ provider: "faux-quick", api: "faux-quick", models: [{ id: "quick", name: "Quick" }] });
  p.models.setProvider(faux.provider);
  p.models.setProvider(quick.provider);
  window.__faux = faux;
  const words = ["the", "vault", "note", "links", "to", "another", "page", "about", "planning", "and", "review"];
  const para = (n) => Array.from({ length: 55 }, (_, i) => words[(i * 7 + n) % 11]).join(" ") + ".";
  const fence = "\`\`\`";
  const code = (n) => fence + "js\\n" + Array.from({ length: 12 }, (_, i) => "const value" + n + "_" + i + " = compute(" + i + ", 'item-" + n + "');").join("\\n") + "\\n" + fence;
  // About 3,000 words: twelve sections, each with a paragraph, a list, a numbered list and a code block.
  window.__long = () => Array.from({ length: 12 }, (_, s) => [
    "## Section " + (s + 1), "",
    para(s) + " See [[Welcome]] and **bold text** with \`inline code\`.", "",
    "- " + para(s + 1), "- " + para(s + 2), "- " + para(s + 3), "",
    "1. " + para(s + 4), "2. " + para(s + 5), "",
    code(s), "",
    para(s + 6), "",
  ].join("\\n")).join("\\n");
  window.__words = (text) => text.split(/\\s+/).filter(Boolean).length;
  // A turn of a normal chat: a short question, and an answer of a paragraph, a list, a small code block and a paragraph.
  window.__seed = async (count, from) => {
    const { ctx } = p.test;
    await p.chat.setModel({ provider: "faux-quick", modelId: "quick" });
    for (let i = from; i < from + count; i++) {
      const answer = para(i) + "\\n\\n- " + para(i + 1) + "\\n- " + para(i + 2) + "\\n\\n" + fence + "js\\nconst x" + i + " = " + i + ";\\n" + fence + "\\n\\n" + para(i + 3);
      // Two copies: once a chat is long enough, Onyx asks the model to summarize it, and that call takes a reply too.
      const reply = () => piAi.fauxAssistantMessage([piAi.fauxText(answer)]);
      quick.setResponses([reply(), reply()]);
      window.__perf.sent = (window.__perf.sent ?? 0) + 1;
      await (await p.chat.send("Question number " + i + ": what should I do about " + para(i).slice(0, 40) + "?")).wait(ctx);
    }
    return true;
  };
  return true;
})()`;

const ms = (n) => `${Math.round(n)} ms`;
const max = (list) => Math.max(0, ...list);

export default async function (obs, t) {
	if (!obs.mobile) return void t.log("skipped: run with ONYX_E2E_MOBILE=1");
	const dom = (js) => obs.eval(`(() => { const root = document.querySelector(${JSON.stringify(VIEW)}); return ${js}; })()`);
	/** Main-thread task time so far, from Chrome's own counters, in ms. */
	const taskMs = async () => (await obs.cdp("Performance.getMetrics")).metrics.find((m) => m.name === "TaskDuration").value * 1000;
	const longTasks = (from, to = Infinity) => obs.eval(`window.__perf.long.filter((e) => e.start >= ${from} && e.start <= ${to})`);
	const closeView = () => obs.eval(`(async () => { app.workspace.detachLeavesOfType("onyx-chat"); await new Promise((r) => setTimeout(r, 300)); return true; })()`);
	const openView = () => obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
	/** Turns sent so far. The model's own context shrinks when Onyx compacts a long chat, so it cannot be counted there. */
	const userTurns = () => obs.eval(`window.__perf.sent`);
	await obs.cdp("Performance.enable");

	await t.step(`running main.js at ${RATE}x takes under ${TARGET.evalMs} ms`, async () => {
		await obs.throttle(RATE);
		// What Obsidian does when it enables a plugin: read the file, compile it, run it, build the plugin class. Three runs, the middle one counts.
		const runs = [];
		for (let i = 0; i < 3; i++) {
			runs.push(
				await obs.eval(`(async () => {
				  const p = app.plugins.getPlugin('onyx-agent'), manifest = app.plugins.manifests['onyx-agent'];
				  const r0 = performance.now();
				  const source = await app.vault.adapter.read(manifest.dir + "/main.js");
				  const r1 = performance.now();
				  const fn = new Function("require", "module", "exports", source);
				  const r2 = performance.now();
				  const module = { exports: {} };
				  fn(p.test.requireNode, module, module.exports);
				  const r3 = performance.now();
				  new (module.exports.default || module.exports)(app, manifest);
				  const r4 = performance.now();
				  return { kb: Math.round(source.length / 1024), read: r1 - r0, compile: r2 - r1, run: r3 - r2, construct: r4 - r3, total: r4 - r1 };
				})()`),
			);
		}
		await obs.throttle(1);
		const mid = runs.sort((a, b) => a.total - b.total)[1];
		t.log(`main.js (${mid.kb} KB): read ${ms(mid.read)}, compile ${ms(mid.compile)}, run ${ms(mid.run)}, build the plugin ${ms(mid.construct)}; compile, run and build ${ms(mid.total)}`);
		t.check(mid.total < TARGET.evalMs, `running main.js took ${ms(mid.total)}`);
	});

	await t.step(`typing in a 50-turn chat at ${RATE}x: no long task over 50 ms`, async () => {
		await obs.eval(SETUP);
		await obs.eval(`window.__seed(50, 0)`);
		const turns = await userTurns();
		t.check(turns === 50, `${turns} turns seeded`);
		await closeView();
		await openView();
		await sleep(2500);
		await dom(`(() => { root.querySelector(".onyx-chat-input").focus(); return true; })()`);
		// Chrome's Event Timing reports an event's time from the key press to the next paint, for events of 16 ms or more.
		await obs.eval(`(() => {
		  window.__perf.keys = [];
		  window.__perf.eventObserver?.disconnect();
		  window.__perf.eventObserver = new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__perf.keys.push({ name: e.name, duration: e.duration }); });
		  window.__perf.eventObserver.observe({ type: "event", durationThreshold: 16 });
		  window.__perf.inputsBefore = performance.eventCounts.get("input") ?? 0;
		  return true;
		})()`);
		await obs.throttle(RATE);
		const from = await obs.eval(`performance.now()`);
		const text = "How do I plan the week for my reading notes? ".repeat(2);
		for (const ch of text) {
			await obs.cdp("Input.dispatchKeyEvent", { type: "keyDown", text: ch, key: ch, unmodifiedText: ch });
			await obs.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
			await sleep(60);
		}
		await sleep(500);
		await obs.throttle(1);
		const typed = await dom(`root.querySelector(".onyx-chat-input").value.length`);
		const long = await longTasks(from);
		const keys = (await obs.eval(`window.__perf.keys`)).filter((e) => e.name === "input").map((e) => e.duration);
		const inputs = await obs.eval(`performance.eventCounts.get("input") - window.__perf.inputsBefore`);
		// What one keystroke costs the page's own code, without the browser's work: run the input handler 100 times at 4x.
		await obs.throttle(RATE);
		const handler = await dom(`(() => {
		  const input = root.querySelector(".onyx-chat-input"), t0 = performance.now();
		  for (let i = 0; i < 100; i++) { input.value += "a"; input.dispatchEvent(new Event("input")); }
		  const took = (performance.now() - t0) / 100;
		  input.value = ""; input.dispatchEvent(new Event("input"));
		  return took;
		})()`);
		await obs.throttle(1);
		t.log(`the input handler takes ${handler.toFixed(2)} ms per keystroke`);
		t.log(`${typed} characters typed; long tasks: ${long.length}, longest ${ms(max(long.map((e) => e.duration)))}`);
		t.log(`input to paint: ${keys.length} of ${inputs} input events took 16 ms or more; longest ${ms(max(keys))}`);
		t.check(typed === text.length, `typed ${typed} of ${text.length} characters`);
		t.check(long.length === 0, `${long.length} long tasks while typing, longest ${ms(max(long.map((e) => e.duration)))}`);
	});

	await t.step(`streaming a 3,000-word answer in a 50-turn chat at ${RATE}x: no long task after the first second, main thread under ${TARGET.busy * 100}% busy`, async () => {
		await obs.eval(`(async () => { const p = app.plugins.getPlugin('onyx-agent'); app.workspace.trigger("onyx:providers-changed"); await p.chat.setModel({ provider: "faux", modelId: "perf" }); return true; })()`);
		await closeView();
		await openView();
		await sleep(2000);
		const words = await obs.eval(`(() => { const { piAi } = app.plugins.getPlugin('onyx-agent').test, text = window.__long(); window.__faux.setResponses([piAi.fauxAssistantMessage([piAi.fauxText(text)])]); return window.__words(text); })()`);
		t.check(words >= 2900, `the answer has only ${words} words`);
		await obs.throttle(RATE);
		const busy0 = await taskMs();
		// The stream can take longer than one DevTools call may wait, so start it and poll.
		await obs.eval(`(() => {
		  const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test;
		  window.__perf.run = { t0: performance.now() };
		  window.__perf.sent++, p.chat.send("Write a long answer.").then((sub) => sub.wait(ctx)).then(() => { window.__perf.run.t1 = performance.now(); });
		  return true;
		})()`);
		// Main-thread busy time in each 10 s of the stream, to see whether it grows as the answer gets longer.
		let run;
		const marks = [busy0];
		for (const start = Date.now(); !(run = await obs.eval(`window.__perf.run`).catch(() => undefined))?.t1; await sleep(1000)) {
			t.check(Date.now() - start < 600_000, "the answer did not finish in ten minutes");
			if (Date.now() - start >= marks.length * 10_000) marks.push(await taskMs());
		}
		const busy1 = await taskMs();
		await obs.throttle(1);
		const wall = run.t1 - run.t0;
		const share = (busy1 - busy0) / wall;
		const all = await longTasks(run.t0, run.t1);
		const late = all.filter((e) => e.start >= run.t0 + 1000);
		const windows = marks.slice(1).map((m, i) => `${Math.round((m - marks[i]) / 100)}%`);
		t.log(`busy in each 10 s: ${windows.join(" ")}`);
		t.log(`wall ${ms(wall)}, main thread busy ${ms(busy1 - busy0)} (${(share * 100).toFixed(1)}%)`);
		t.log(`long tasks: ${all.length} in all, ${late.length} after the first second; longest ${ms(max(all.map((e) => e.duration)))}, longest after the first second ${ms(max(late.map((e) => e.duration)))}`);
		await sleep(500);
		const shown = await dom(`({ words: window.__words([...root.querySelectorAll(".onyx-chat-answer")].at(-1).textContent), blocks: root.querySelectorAll(".onyx-chat-turn:last-child .onyx-chat-answer pre").length, headings: root.querySelectorAll(".onyx-chat-turn:last-child .onyx-chat-answer h2").length })`);
		t.log(`drawn at the end: ${shown.words} words, ${shown.blocks} code blocks, ${shown.headings} headings`);
		t.check(shown.blocks === 12 && shown.headings === 12, `the finished answer is not drawn completely: ${JSON.stringify(shown)}`);
		t.check(late.length === 0, `${late.length} long tasks after the first second, longest ${ms(max(late.map((e) => e.duration)))}`);
		t.check(share < TARGET.busy, `the main thread was ${(share * 100).toFixed(1)}% busy`);
		// A stream that gets slower as the answer grows shows in its last seconds, not in the average.
		const worst = Math.max(...marks.slice(1).map((m, i) => (m - marks[i]) / 10_000));
		t.check(worst < TARGET.busy, `the busiest 10 s of the stream kept the main thread ${(worst * 100).toFixed(1)}% busy`);
	});

	await t.step(`plugin onload under ${TARGET.onload} ms, chat usable within ${TARGET.ready} ms of the layout being ready (200 turns of history, ${RATE}x)`, async () => {
		await obs.eval(`window.__seed(149, 51)`);
		const turns = await userTurns();
		t.check(turns === 200, `${turns} turns seeded`);
		await closeView();
		await obs.throttle(RATE);
		// Wraps Obsidian's Plugin.load, which runs `onload`, to time `onload` from outside: the time before it (read main.js, run it, build the
		// plugin), `onload` itself, and how long after it the chat is set.
		const r = await obs.eval(`(async () => {
		  const old = app.plugins.getPlugin("onyx-agent");
		  const proto = Object.getPrototypeOf(Object.getPrototypeOf(old));
		  const own = Object.getOwnPropertyDescriptor(proto, "load");
		  const original = proto.load;
		  const m = {};
		  proto.load = function (...args) {
		    if (this.manifest?.id !== "onyx-agent") return original.apply(this, args);
		    const onload = this.onload;
		    this.onload = async (...a) => { m.onloadStart = performance.now(); try { return await onload.apply(this, a); } finally { m.onloadEnd = performance.now(); } };
		    return original.apply(this, args);
		  };
		  const long0 = window.__perf.long.length;
		  try {
		    await app.plugins.disablePlugin("onyx-agent");
		    m.start = performance.now();
		    await app.plugins.enablePlugin("onyx-agent");
		    m.enabled = performance.now();
		    const p = app.plugins.getPlugin("onyx-agent");
		    while (!p.chat) await new Promise((r) => setTimeout(r, 5));
		    m.chatSet = performance.now();
		    await new Promise((r) => setTimeout(r, 300));
		  } finally {
		    if (own) Object.defineProperty(proto, "load", own); else delete proto.load;
		  }
		  return { ...m, long: window.__perf.long.slice(long0) };
		})()`);
		await obs.throttle(1);
		const before = r.onloadStart - r.start, onload = r.onloadEnd - r.onloadStart, ready = Math.max(0, r.chatSet - r.onloadEnd);
		t.log(`before onload (read main.js, run it, build the plugin) ${ms(before)}; onload ${ms(onload)}; chat set ${ms(ready)} after onload returned; enablePlugin took ${ms(r.enabled - r.start)}`);
		t.log(`long tasks during enable: ${r.long.length}, longest ${ms(max(r.long.map((e) => e.duration)))}`);
		t.check(onload < TARGET.onload, `onload took ${ms(onload)}`);
		t.check(ready < TARGET.ready, `the chat was set ${ms(ready)} after onload`);
	});

	await t.step(`opening the view on a 200-turn chat at ${RATE}x: first paint under ${TARGET.firstPaint} ms; earlier turns load on demand; scrolling`, async () => {
		await closeView();
		await sleep(500);
		await obs.throttle(RATE);
		const r = await obs.eval(`(async () => {
		  const sel = ${JSON.stringify(VIEW)};
		  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
		  const long0 = window.__perf.long.length;
		  const t0 = performance.now();
		  let firstTurn;
		  const seen = new Promise((resolve) => {
		    const watcher = new MutationObserver(() => {
		      if (document.querySelector(sel + " .onyx-chat-turn")) { firstTurn = performance.now(); watcher.disconnect(); resolve(); }
		    });
		    watcher.observe(document.body, { childList: true, subtree: true });
		  });
		  app.commands.executeCommandById("onyx-agent:open-onyx");
		  await seen;
		  await frame();
		  const firstPaint = performance.now();
		  const root = document.querySelector(sel);
		  const answers = () => [...root.querySelectorAll(".onyx-chat-answer:not(.is-empty)")];
		  const drawn = () => answers().filter((a) => a.childElementCount > 0).length;
		  const turns = () => answers().length;
		  for (let i = 0; drawn() < turns() && i < 500; i++) await new Promise((r) => setTimeout(r, 20));
		  const complete = performance.now();
		  await frame();
		  return { firstTurn: firstTurn - t0, firstPaint: firstPaint - t0, complete: complete - t0, undrawn: answers().map((a, i) => (a.childElementCount > 0 ? null : { i, cls: a.className, turn: a.parentElement.className, html: a.innerHTML.slice(0, 80), user: a.parentElement.querySelector('.onyx-chat-user-text')?.textContent.slice(0, 30) })).filter(Boolean), turns: root.querySelectorAll(".onyx-chat-turn").length, earlier: getComputedStyle(root.querySelector(".onyx-chat-earlier")).display !== "none", long: window.__perf.long.slice(long0) };
		})()`);
		t.log(`first turn in the DOM ${ms(r.firstTurn)}, first paint ${ms(r.firstPaint)}, every answer drawn ${ms(r.complete)} (undrawn: ${JSON.stringify(r.undrawn)}); ${r.turns} turns at first, "Load earlier" ${r.earlier ? "shown" : "hidden"}`);
		t.log(`long tasks while opening: ${r.long.length}, longest ${ms(max(r.long.map((e) => e.duration)))}`);
		const more = await obs.eval(`(async () => {
		  const root = document.querySelector(${JSON.stringify(VIEW)}), before = root.querySelectorAll(".onyx-chat-turn").length, long0 = window.__perf.long.length, t0 = performance.now();
		  root.querySelector(".onyx-chat-earlier").click();
		  while (root.querySelectorAll(".onyx-chat-turn").length === before) await new Promise((r) => setTimeout(r, 20));
		  await new Promise((r) => setTimeout(r, 1500));
		  return { before, after: root.querySelectorAll(".onyx-chat-turn").length, took: performance.now() - t0 - 1500, long: window.__perf.long.slice(long0) };
		})()`);
		t.log(`"Load earlier": ${more.before} -> ${more.after} turns in ${ms(more.took)}; long tasks ${more.long.length}, longest ${ms(max(more.long.map((e) => e.duration)))}`);
		// Scroll from the newest message to the oldest loaded one, 300 px a frame, and watch the frame gaps.
		const scroll = await obs.eval(`(async () => {
		  const root = document.querySelector(${JSON.stringify(VIEW)}), s = root.querySelector(".onyx-chat-scroll");
		  s.scrollTop = s.scrollHeight;
		  await new Promise((r) => setTimeout(r, 500));
		  const gaps = [], long0 = window.__perf.long.length;
		  let last = performance.now();
		  while (s.scrollTop > 0) {
		    await new Promise((r) => requestAnimationFrame(r));
		    const now = performance.now();
		    gaps.push(now - last);
		    last = now;
		    s.scrollTop = Math.max(0, s.scrollTop - 300);
		  }
		  return { frames: gaps.length, worst: Math.max(...gaps), slow: gaps.filter((g) => g > 50).length, long: window.__perf.long.slice(long0) };
		})()`);
		await obs.throttle(1);
		t.log(`scrolling up ${scroll.frames} frames: worst frame ${ms(scroll.worst)}, ${scroll.slow} over 50 ms; long tasks ${scroll.long.length}`);
		t.check(r.undrawn.length === 0, `answers left undrawn: ${JSON.stringify(r.undrawn)}`);
		t.check(r.firstPaint < TARGET.firstPaint, `first paint took ${ms(r.firstPaint)}`);
		t.check(more.after > more.before, "Load earlier did not load more turns");
	});
}
