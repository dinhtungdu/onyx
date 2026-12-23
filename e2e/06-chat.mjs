// The Onyx chat view in real Obsidian, driven by a scripted faux model. Every state is drawn, checked in the DOM and
// screenshotted at sidebar width (in mobile mode, at 390x844 with Onyx in the right drawer): no provider, empty, streaming with work open, finished with markdown and a wiki link,
// a queued message, stopped with Retry, a model error, the model picker, the delete confirm, and history after a reload.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = ".workspace-leaf-content[data-type='onyx-chat']";

const SETUP = `(() => {
  const p = app.plugins.getPlugin('onyx-agent'), { piAi, piDurable, piSchema } = p.test;
  const many = Array.from({ length: 40 }, (_, i) => ({ id: "model-" + String(i + 1).padStart(2, "0"), name: "Model " + (i + 1), reasoning: i % 2 === 0 }));
  // On a phone answers arrive whole, as through requestUrl: no streaming, and a delay before each reply (see __reply).
  const rate = app.isMobile ? undefined : 14;
  const faux = piAi.fauxProvider({ tokensPerSecond: rate, models: many });
  const other = piAi.fauxProvider({ provider: "faux-two", api: "faux-two", tokensPerSecond: rate, models: [{ id: "small", name: "Small" }, { id: "big", name: "Big", reasoning: true }] });
  window.__faux = faux;
  window.__reply = (message, ms) => app.isMobile ? async () => { await new Promise((r) => setTimeout(r, ms)); return message; } : message;
  window.__connect = () => { p.models.setProvider(faux.provider); p.models.setProvider(other.provider); app.workspace.trigger("onyx:providers-changed"); return true; };
  window.__disconnect = () => { p.models.deleteProvider("faux"); p.models.deleteProvider("faux-two"); app.workspace.trigger("onyx:providers-changed"); return true; };
  p.chat.registry.install(piDurable.defineExtension({ name: "e2e-chat", tools: [piDurable.defineTool({
    name: "test_echo", description: "Echo text back", parameters: piSchema.obj({ text: piSchema.str() }),
    async execute(args) { await new Promise((r) => setTimeout(r, 800)); return { output: [{ type: "text", text: "echoed " + args.text }] }; },
  })] }));
  return true;
})()`;

export default async function (obs, t) {
	const mobile = obs.mobile;
	const dom = (js) => obs.eval(`(() => { const root = document.querySelector(${JSON.stringify(VIEW)}); return ${js}; })()`);
	const waitFor = async (js, what, ms = 30000) => {
		for (const start = Date.now(); ; await sleep(250)) {
			if (await dom(js).catch(() => false)) return;
			t.check(Date.now() - start < ms, `timed out waiting for ${what}`);
		}
	};
	const shotEl = async (name, selector = VIEW) => {
		if (mobile) return void (await obs.screenshot(`chat-${name}`)); // the drawer is only part of the phone screen
		await run("agent-browser", ["--session", `onyx-${obs.port}`, "--cdp", String(obs.port), "screenshot", selector, join(obs.shots, `chat-${name}.png`)]);
	};
	const shotAll = (name) => obs.screenshot(`chat-${name}`);
	const faux = (js) => obs.eval(`(async () => { const p = app.plugins.getPlugin('onyx-agent'), f = window.__faux, { piAi } = p.test; ${js} return true; })()`);
	const type = (text) => dom(`(() => { const i = root.querySelector(".onyx-chat-input"); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event("input")); return true; })()`);
	/** The send button, which is how a phone sends (Enter there adds a newline). */
	const clickSend = () => dom(`(() => { root.querySelector(".onyx-chat-send").click(); return true; })()`);
	const send = async () => (mobile ? clickSend() : press("Enter"));
	const press = (key, extra = "{}") => dom(`(() => { const i = root.querySelector(".onyx-chat-input"); i.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, ...${extra} })); return true; })()`);
	const clickMenu = (title) => obs.eval(`(() => { const item = [...document.querySelectorAll(".menu .menu-item")].find((m) => m.textContent.startsWith(${JSON.stringify(title)})); if (!item) return false; item.click(); return true; })()`);
	const openMenu = async () => {
		// A phone drawer hides the view header, so the menu button is in the view itself.
		await dom(`(() => { ${mobile ? `root.querySelector(".onyx-chat-bar button")` : `root.closest(".workspace-leaf").querySelector(".view-action[aria-label='Onyx menu']")`}.click(); return true; })()`);
		await sleep(300);
	};
	/** On a phone the drawer is not always still open after something else took the screen. */
	const ensureDrawer = async () => {
		if (!mobile || !(await obs.eval(`app.workspace.rightSplit.collapsed`))) return;
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		await sleep(800);
	};
	const closeMenu = async () => {
		await obs.eval(`(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true; })()`);
		await sleep(400);
		await ensureDrawer();
	};
	const settled = (n) => `(root.querySelectorAll(".onyx-chat-turn").length === ${n}) && root.querySelector(".onyx-chat-send").getAttribute("aria-label") !== "Stop response"`;

	await t.step("no provider connected: the Connect a Provider card, and its button opens Onyx settings", async () => {
		await obs.eval(SETUP);
		const none = await obs.eval(`app.plugins.getPlugin('onyx-agent').models.getAvailable().then((m) => m.length)`);
		t.check(none === 0, `a provider is already connected (${none} models); the test needs none`);
		if (mobile) {
			await sleep(500);
			await shotAll("00-before-opening");
		}
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		await waitFor(`root && root.querySelector(".onyx-chat-connect")?.style.display !== "none"`, "the Connect card");
		const r = await dom(`({ card: root.querySelector(".onyx-chat-connect").style.display !== "none", text: root.querySelector(".onyx-chat-connect-text").textContent, side: !!root.closest(${JSON.stringify(mobile ? ".workspace-drawer.mod-right" : ".mod-right-split")}), views: app.workspace.getLeavesOfType("onyx-chat").length, send: root.querySelector(".onyx-chat-send").style.display === "none", focused: document.activeElement === root.querySelector(".onyx-chat-input") })`);
		t.check(r.card && r.side && r.views === 1 && r.send, `unexpected ${JSON.stringify(r)}`);
		// On a phone, opening must not raise the keyboard.
		t.check(r.focused === !mobile, `composer focus is ${r.focused}`);
		t.log(r.text);
		await sleep(800); // the sidebar finishes sliding open
		await shotEl("01-no-provider");
		await dom(`(() => { root.querySelector(".onyx-chat-connect button").click(); return true; })()`);
		await sleep(1500);
		await obs.tab("t1");
		const tab = await obs.eval(`app.setting.activeTab?.id`);
		await obs.tab("t2");
		await sleep(mobile ? 1000 : 500); // the settings sheet finishes sliding up
		await obs.screenshot("chat-02-connect-opens-settings");
		await obs.tab("t1");
		t.check(tab === "onyx-agent", `settings tab is ${tab}`);
		await obs.eval(`(() => { app.setting.close(); return true; })()`);
		if (mobile) await sleep(1000); // the settings sheet finishes sliding down
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		const views = await obs.eval(`app.workspace.getLeavesOfType("onyx-chat").length`);
		t.check(views === 1, `the command made ${views} views`);
	});

	await t.step("a provider connects (providers-changed): the card goes, the empty state shows", async () => {
		await obs.eval(`window.__connect()`);
		await waitFor(`root.querySelector(".onyx-chat-connect").style.display === "none" && root.querySelector(".onyx-chat-empty").style.display !== "none"`, "the empty state");
		const r = await dom(`({ title: root.querySelector(".onyx-chat-empty-title").textContent, sub: root.querySelector(".onyx-chat-empty-sub").textContent, ph: root.querySelector(".onyx-chat-input").placeholder })`);
		t.check(r.title === "What's on your mind?" && r.sub === "Your ongoing assistant for this vault." && r.ph === "Ask anything", JSON.stringify(r));
		// Markup's box: 18 px corners, a 1 px border, no fill, 10 px side and bottom margins (6 on top), 8 px by 10 px padding. The paperclip is the only button.
		const box = await dom(`(() => { const c = root.querySelector(".onyx-chat-composer"), s = getComputedStyle(c), v = root.querySelector(".onyx-chat").getBoundingClientRect(), r = c.getBoundingClientRect(), clip = root.querySelector(".onyx-chat-clip").getBoundingClientRect(), row = document.querySelector(".workspace-drawer.mod-right .workspace-drawer-tab-options"), bar = document.querySelector(".status-bar");
		  return { height: Math.round(r.height), toRow: row ? Math.round(row.getBoundingClientRect().top - r.bottom) : null, toStatusBar: bar ? Math.round(bar.getBoundingClientRect().top - r.bottom) : null, radius: s.borderTopLeftRadius, border: s.borderTopWidth, fill: s.backgroundColor, pad: s.padding, margin: s.margin, left: Math.round(r.left - v.left), right: Math.round(v.right - r.right), bottom: Math.round(v.bottom - r.bottom), placeholder: root.querySelector(".onyx-chat-input").placeholder,
		    send: root.querySelector(".onyx-chat-send").style.display, label: root.querySelector(".onyx-chat-clip").getAttribute("aria-label"), clip: [Math.round(clip.width), Math.round(clip.height)], clipIcon: Math.round(root.querySelector(".onyx-chat-clip svg").getBoundingClientRect().width), sideways: c.scrollWidth > c.clientWidth || document.documentElement.scrollWidth > window.innerWidth }; })()`);
		t.check(box.radius === "18px" && box.border === "1px" && box.fill === "rgba(0, 0, 0, 0)" && box.pad === "8px 10px" && box.margin === "6px 10px 10px", `composer box: ${JSON.stringify(box)}`);
		t.check(box.left === 10 && box.right === 10 && !box.sideways, `composer position: ${JSON.stringify(box)}`);
		t.check(box.height <= 110, `the empty box is ${box.height} px tall`);
		// Inside a phone drawer the box sits at most 12 px above the drawer's bottom row. On desktop it only clears the floating status bar.
		if (mobile) t.check(box.toRow !== null && box.toRow >= 0 && box.toRow <= 12, `the box is ${box.toRow} px above the drawer row`);
		else t.check(box.toStatusBar !== null && box.toStatusBar >= 0 && box.toStatusBar <= 12, `the box is ${box.toStatusBar} px above the status bar`);
		t.check(box.send === "none" && box.label === "Attach files" && box.clip[0] === 36 && box.clip[1] === 36 && box.clipIcon === 16, `composer buttons: ${JSON.stringify(box)}`);
		// The chat text is one step below the note text and follows the user's own size.
		const type = await dom(`(() => { const note = parseFloat(getComputedStyle(document.body).getPropertyValue("--font-text-size")), px = (q) => parseFloat(getComputedStyle(root.querySelector(q)).fontSize); return { note, input: px(".onyx-chat-input"), title: px(".onyx-chat-empty-title"), sub: px(".onyx-chat-empty-sub") }; })()`);
		t.check(Math.abs(type.input - type.note * 0.9375) < 0.1 && type.input < type.note && type.sub < type.input, `chat fonts: ${JSON.stringify(type)}`);
		await shotEl("03-empty");
	});

	await t.step(mobile ? "working: a spinner while the reply is awaited, work open with a running tool, the answer arrives whole, model change is blocked" : "streaming: work open with thinking and a running tool, answer streams, model change is blocked", async () => {
		const longPath = "/Users/tung/Documents/Vault/Some/Very/Deeply/Nested/Folder/With/A/Long/File-Name-That-Never-Ends.md";
		const code = "```ts\\nconst result = await someVeryLongFunctionName(argumentNumberOne, argumentNumberTwo, argumentNumberThree);\\n```";
		await faux(`f.setResponses([
		  window.__reply(piAi.fauxAssistantMessage([piAi.fauxThinking("The user wants a summary. I should echo a test string first."), piAi.fauxText("Checking with a tool."), piAi.fauxToolCall("test_echo", { text: "onyx" })], { stopReason: "toolUse" }), 2500),
		  window.__reply(piAi.fauxAssistantMessage([piAi.fauxText("Here is what I found:\\n\\n- It opens with [[Welcome to Markup]]\\n- See also [[Small rituals]]\\n\\nThe tool said **echoed onyx**.${mobile ? ` A long path: ${longPath}\\n\\n${code}` : ""}")]), 4000),
		]); await p.chat.setModel({ provider: "faux", modelId: "model-01" });`);
		await type("Summarize my welcome note");
		await send();
		if (mobile) {
			// No streamed text on a phone: the work row says Onyx is working, with a spinner and nothing else yet.
			await waitFor(`root.querySelector(".onyx-chat-work.is-working")`, "the working row");
			const w = await dom(`({ title: root.querySelector(".onyx-chat-work-title").textContent, spinner: getComputedStyle(root.querySelector(".onyx-chat-work-title"), "::before").animationName, answer: root.querySelector(".onyx-chat-answer").textContent })`);
			t.check(w.title === "Working…" && w.spinner === "onyx-spin" && w.answer === "", JSON.stringify(w));
			await shotEl("04a-working-waiting");
		}
		await waitFor(`root.querySelector(".onyx-chat-work.is-open") && root.querySelector(".onyx-chat-tool-name")`, "the open work disclosure");
		const early = await dom(`({ title: root.querySelector(".onyx-chat-work-title").textContent, draft: root.querySelector(".onyx-chat-input").value, stop: root.querySelector(".onyx-chat-send").getAttribute("aria-label"), square: Math.round(root.querySelector(".onyx-chat-send svg").getBoundingClientRect().width), circle: getComputedStyle(root.querySelector(".onyx-chat-send"), "::before").width })`);
		t.check(early.title === "Working…" && early.draft === "" && early.stop === "Stop response" && early.square === 10 && early.circle === "24px", JSON.stringify(early));
		await shotEl("04-streaming-work-open");
		// While busy, the model item is disabled.
		await openMenu();
		const disabled = await obs.eval(`[...document.querySelectorAll(".menu .menu-item")].filter((m) => /^(Model|Effort):/.test(m.textContent)).map((m) => m.classList.contains("is-disabled"))`);
		t.check(disabled.length === 2 && disabled.every(Boolean), `model and effort should be disabled while busy: ${disabled}`);
		await closeMenu();
		if (mobile) {
			// The answer arrives in one piece: the first time it has any text, it has all of it.
			await waitFor(`root.querySelector(".onyx-chat-answer").textContent.length > 0`, "the whole answer");
			const whole = await dom(`root.querySelector(".onyx-chat-answer").textContent`);
			t.check(whole.includes("echoed onyx") && whole.includes("someVeryLongFunctionName"), `the answer arrived in pieces: ${whole}`);
		} else {
			await waitFor(`root.querySelector(".onyx-chat-answer").textContent.length > 25 && root.querySelector(".onyx-chat-send").getAttribute("aria-label") === "Stop response"`, "the answer streaming");
			await shotEl("05-streaming-answer");
		}
		await waitFor(settled(1), "the turn to finish");
	});

	await t.step("finished: work collapsed and titled, markdown answer with wiki links, a click opens the note", async () => {
		const r = await dom(`({ title: root.querySelector(".onyx-chat-work-title").textContent, open: root.querySelector(".onyx-chat-work").classList.contains("is-open"),
		  links: [...root.querySelectorAll(".onyx-chat-answer a.internal-link")].map((a) => a.textContent), items: root.querySelectorAll(".onyx-chat-answer li").length,
		  strong: root.querySelector(".onyx-chat-answer strong")?.textContent, status: [...root.querySelectorAll(".onyx-chat-status")].map((s) => s.textContent), user: root.querySelector(".onyx-chat-user-text").textContent })`);
		t.check(r.title === "Work · 1 tool" && !r.open, `work: ${JSON.stringify(r)}`);
		t.check(r.links.join() === "Welcome to Markup,Small rituals" && r.items === 2 && r.strong === "echoed onyx", `answer: ${JSON.stringify(r)}`);
		t.check(r.status.join() === "Done" && r.user === "Summarize my welcome note", JSON.stringify(r));
		// Every chat text is the one-step-smaller size; the work row and tool rows are smaller still.
		const f = await dom(`(() => { const note = parseFloat(getComputedStyle(document.body).getPropertyValue("--font-text-size")), px = (q) => parseFloat(getComputedStyle(root.querySelector(q)).fontSize); return { note, answer: px(".onyx-chat-answer"), user: px(".onyx-chat-user-text"), work: px(".onyx-chat-work-head"), tool: px(".onyx-chat-tool-name") }; })()`);
		t.check(Math.abs(f.answer - f.note * 0.9375) < 0.1 && Math.abs(f.user - f.answer) < 0.1 && f.work < f.answer && f.tool < f.work, `fonts: ${JSON.stringify(f)}`);
		if (mobile) {
			// Long paths and code wrap: nothing in the chat scrolls sideways, and every tap target is at least 32 px (Android's own minimum).
			const m = await dom(`(() => { const s = root.querySelector(".onyx-chat-scroll"); const wide = [...root.querySelectorAll(".onyx-chat-answer, .onyx-chat-answer pre, .onyx-chat-answer code")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.tagName);
			  const small = [".onyx-chat-bar button", ".onyx-chat-work-head", ".onyx-chat-clip"].map((q) => [q, Math.round(root.querySelector(q).getBoundingClientRect().height), Math.round(root.querySelector(q).getBoundingClientRect().width)]).filter(([, h, w]) => h < 32 || w < 32);
			  return { sideways: s.scrollWidth > s.clientWidth, wide, small, code: !!root.querySelector(".onyx-chat-answer pre") }; })()`);
			t.check(!m.sideways && !m.wide.length && !m.small.length && m.code, `layout: ${JSON.stringify(m)}`);
		}
		await shotEl("06-finished-collapsed");
		// Expand the disclosure and the tool row.
		await dom(`(() => { root.querySelector(".onyx-chat-work-head").click(); root.querySelector(".onyx-chat-tool-head").click(); return true; })()`);
		if (mobile) {
			const small = await dom(`[".onyx-chat-tool-head"].map((q) => root.querySelector(q).getBoundingClientRect().height).filter((h) => h < 32)`);
			t.check(!small.length, `tool row is under 32 px: ${small}`);
		}
		const body = await dom(`root.querySelector(".onyx-chat-tool-body").textContent`);
		t.check(body.includes('"text": "onyx"') && body.includes("echoed onyx"), `tool body: ${body}`);
		await shotEl("07-finished-work-expanded");
		await dom(`(() => { root.querySelector(".onyx-chat-tool-head").click(); root.querySelector(".onyx-chat-work-head").click(); return true; })()`);
		await dom(`(() => { root.querySelector(".onyx-chat-answer a.internal-link").click(); return true; })()`);
		await sleep(1000);
		const open = await obs.eval(`app.workspace.getActiveFile()?.basename`);
		t.check(open === "Welcome to Markup", `active note is ${open}`);
		await shotAll("08-link-opened-note");
		if (mobile) {
			// The drawer closes behind the note, as for any link in a phone drawer. Open Onyx again for the next steps.
			t.check(await obs.eval(`app.workspace.rightSplit.collapsed`), "the drawer should close when a link opens a note");
			await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
			await sleep(800);
		}
	});

	await t.step(mobile ? "Enter adds a newline and Send sends; an empty draft cannot send" : "Enter sends, Shift+Enter does not; an empty draft cannot send", async () => {
		await type("one\ntwo");
		if (mobile) {
			const prevented = await dom(`(() => { const i = root.querySelector(".onyx-chat-input"); return !i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); })()`);
			t.check(!prevented, "Enter should be left to the keyboard (a newline), not taken as send");
		} else await press("Enter", "{ shiftKey: true }");
		const still = await dom(`({ draft: root.querySelector(".onyx-chat-input").value, turns: root.querySelectorAll(".onyx-chat-turn").length })`);
		t.check(still.draft === "one\ntwo" && still.turns === 1, `shift+enter sent: ${JSON.stringify(still)}`);
		const grown = await dom(`root.querySelector(".onyx-chat-input").offsetHeight`);
		t.check(grown > 40, `the input did not grow (${grown}px)`);
		// Idle with a draft: the Send button, a 24 px black circle in a 36 px touch area with a white arrow.
		const btn = await dom(`(() => { const b = root.querySelector(".onyx-chat-send"), r = b.getBoundingClientRect(), s = getComputedStyle(b), c = getComputedStyle(b, "::before"); return { label: b.getAttribute("aria-label"), shown: b.style.display !== "none", disabled: b.disabled, size: [Math.round(r.width), Math.round(r.height)], arrow: Math.round(b.querySelector("svg").getBoundingClientRect().width), circle: [c.width, c.height, c.borderTopLeftRadius], fill: c.backgroundColor, glyph: s.color }; })()`);
		t.check(btn.label === "Send message" && btn.shown && !btn.disabled && btn.size.join() === "36,36" && btn.arrow === 12 && btn.circle.join() === "24px,24px,50%", `send button: ${JSON.stringify(btn)}`);
		await shotEl("03a-typing-send");
		await type("");
		const dis = await dom(`root.querySelector(".onyx-chat-send").style.display === "none"`);
		t.check(dis, "there should be no button with an empty draft and nothing running");
	});

	await t.step("queued: a message sent while busy shows as Queued; the button is Send with a draft, Stop without", async () => {
		await faux(`f.setResponses([window.__reply(piAi.fauxAssistantMessage([piAi.fauxText("Counting slowly: " + Array.from({ length: 60 }, (_, i) => "n" + i).join(" "))]), 9000), piAi.fauxAssistantMessage([piAi.fauxText("second answer")])]);`);
		await type("count slowly");
		await send();
		// On a phone nothing streams, so the turn is busy with no answer text yet.
		await waitFor(mobile ? `root.querySelectorAll(".onyx-chat-turn").length === 2 && root.querySelector(".onyx-chat-send").getAttribute("aria-label") === "Stop response"` : `root.querySelectorAll(".onyx-chat-turn").length === 2 && [...root.querySelectorAll(".onyx-chat-answer")].at(-1).textContent.length > 20`, "the second turn to be busy");
		await type("and then say hi");
		const label = await dom(`root.querySelector(".onyx-chat-send").getAttribute("aria-label")`);
		t.check(label === "Queue message", `busy with a draft: ${label}`);
		await shotEl("09a-busy-draft-queue");
		await send();
		await waitFor(`root.querySelector(".onyx-chat-queued")`, "the queued bubble");
		const q = await dom(`({ label: root.querySelector(".onyx-chat-queued-label").textContent, text: root.querySelector(".onyx-chat-queued-text").textContent, button: root.querySelector(".onyx-chat-send").getAttribute("aria-label") })`);
		t.check(q.label === "Queued" && q.text === "and then say hi" && q.button === "Stop response", JSON.stringify(q));
		await shotEl("09-queued");
	});

	await t.step("stopped: the error line and Retry; Retry continues the answer", async () => {
		await dom(`(() => { root.querySelector(".onyx-chat-send").click(); return true; })()`);
		await waitFor(`root.querySelector(".onyx-chat-notice").style.display !== "none" && root.querySelector(".onyx-chat-retry").style.display !== "none"`, "the stopped notice with Retry");
		const r = await dom(`({ notice: root.querySelector(".onyx-chat-notice-text").textContent, queued: root.querySelectorAll(".onyx-chat-queued").length, answer: [...root.querySelectorAll(".onyx-chat-answer")].at(-1).textContent.slice(0, 40) })`);
		if (mobile) {
			// The request cannot be cancelled, so it finishes behind the scenes. Its answer must stay unseen.
			t.check(/stopped/i.test(r.notice) && r.queued === 0 && r.answer === "", JSON.stringify(r));
			await shotEl("10-stopped-retry");
			await sleep(9500);
			const late = await dom(`({ answer: [...root.querySelectorAll(".onyx-chat-answer")].at(-1).textContent, notice: root.querySelector(".onyx-chat-notice-text").textContent, retry: root.querySelector(".onyx-chat-retry").style.display !== "none" })`);
			t.check(late.answer === "" && /stopped/i.test(late.notice) && late.retry, `a stopped answer showed up late: ${JSON.stringify(late)}`);
		} else {
			t.check(/stopped/i.test(r.notice) && r.queued === 0 && r.answer.startsWith("Counting slowly"), JSON.stringify(r));
			await shotEl("10-stopped-retry");
		}
		await faux(`f.setResponses([window.__reply(piAi.fauxAssistantMessage([piAi.fauxText("Picked up where I left off.")]), 1000)]);`);
		await dom(`(() => { root.querySelector(".onyx-chat-retry").click(); return true; })()`);
		await waitFor(`root.querySelector(".onyx-chat-notice").style.display === "none" && ${settled(2)}`, "the retry to finish");
		const last = await dom(`[...root.querySelectorAll(".onyx-chat-answer")].at(-1).textContent`);
		t.check(last.includes("Picked up"), last);
	});

	await t.step("a model error: the retry line while it backs off, then the failure and Retry", async () => {
		const error = `piAi.fauxAssistantMessage([], { stopReason: "error", errorMessage: "429 rate limit exceeded (e2e)" })`;
		await faux(`f.setResponses([${error}, ${error}, ${error}, ${error}, ${error}]);`);
		await type("this one will fail");
		await send();
		let sawRetry = false;
		await waitFor(`(() => { const n = root.querySelector(".onyx-chat-notice"); return n.style.display !== "none" && n.textContent.includes("Retrying") })()`, "the retrying line", 20000).then(
			async () => {
				sawRetry = true;
				await shotEl("11-model-error-retrying");
			},
			() => {},
		);
		t.log(sawRetry ? "saw the retrying line" : "no retrying line (the error was not retried)");
		await waitFor(`root.querySelector(".onyx-chat-notice-text").textContent.includes("Response failed")`, "the failure", 90000);
		const r = await dom(`({ text: root.querySelector(".onyx-chat-notice-text").textContent, retry: root.querySelector(".onyx-chat-retry").style.display !== "none" })`);
		t.check(r.text.includes("429 rate limit exceeded (e2e)") && r.retry, JSON.stringify(r));
		await shotEl("12-model-error");
		await faux(`f.setResponses([window.__reply(piAi.fauxAssistantMessage([piAi.fauxText("Recovered after the error.\\n\\n" + Array.from({ length: 24 }, (_, i) => "- point " + (i + 1)).join("\\n"))]), 1000)]);`);
		await dom(`(() => { root.querySelector(".onyx-chat-retry").click(); return true; })()`);
		await waitFor(`root.querySelector(".onyx-chat-notice").style.display === "none" && ${settled(3)}`, "the recovery");
	});

	await t.step("a rejected send keeps the draft", async () => {
		await obs.eval(`(() => { const a = app.plugins.getPlugin('onyx-agent').chat, real = a.send.bind(a); window.__realSend = real; a.send = async () => { throw new Error("disk is full (e2e)"); }; return true; })()`);
		await type("keep me");
		await send();
		await waitFor(`root.querySelector(".onyx-chat-notice-text").textContent.includes("Could not send")`, "the send error");
		const r = await dom(`({ draft: root.querySelector(".onyx-chat-input").value, text: root.querySelector(".onyx-chat-notice-text").textContent, retry: root.querySelector(".onyx-chat-retry").style.display })`);
		t.check(r.draft === "keep me" && r.text.includes("disk is full (e2e)") && r.retry === "none", JSON.stringify(r));
		const seen = await dom(`(() => { const n = root.querySelector(".onyx-chat-notice").getBoundingClientRect(), s = root.querySelector(".onyx-chat-scroll").getBoundingClientRect(); return n.top >= s.top && n.bottom <= s.bottom + 1; })()`);
		t.check(seen, "the send error is out of sight below the messages");
		await shotEl("13-send-rejected");
		await obs.eval(`(() => { app.plugins.getPlugin('onyx-agent').chat.send = window.__realSend; return true; })()`);
		await type("");
	});

	await t.step("scroll: scrolling up stops following and shows the latest button; the button follows again", async () => {
		await dom(`(() => { const s = root.querySelector(".onyx-chat-scroll"); s.scrollTop = 0; s.dispatchEvent(new Event("scroll")); return true; })()`);
		const up = await dom(`({ btn: root.querySelector(".onyx-chat-to-latest").style.display, scrollable: root.querySelector(".onyx-chat-scroll").scrollHeight > root.querySelector(".onyx-chat-scroll").clientHeight })`);
		t.check(up.scrollable && up.btn !== "none", `latest button hidden after scrolling up: ${JSON.stringify(up)}`);
		const gap = await dom(`(() => { const b = root.querySelector(".onyx-chat-to-latest").getBoundingClientRect(), c = root.querySelector(".onyx-chat-composer").getBoundingClientRect(); return { above: Math.round(c.top - b.bottom), inside: b.right <= c.right && b.left >= c.left }; })()`);
		t.check(gap.above >= 8 && gap.inside, `the latest button is not above the box: ${JSON.stringify(gap)}`);
		await shotEl("14-scrolled-up");
		await dom(`(() => { root.querySelector(".onyx-chat-to-latest").click(); return true; })()`);
		await sleep(300);
		const down = await dom(`({ btn: root.querySelector(".onyx-chat-to-latest").style.display, gap: root.querySelector(".onyx-chat-scroll").scrollHeight - root.querySelector(".onyx-chat-scroll").scrollTop - root.querySelector(".onyx-chat-scroll").clientHeight })`);
		t.check(down.btn === "none" && down.gap < 4, JSON.stringify(down));
	});

	if (mobile) await t.step("keyboard: with the keyboard open the box ends just above it and the newest message stays in view; closed, nothing moves", async () => {
		const KB = 300;
		const keyboard = (open) => obs.eval(`(() => { document.documentElement.style.setProperty("--keyboard-height", ${open ? `"${KB}px"` : `"0px"`}); window.dispatchEvent(new Event(${open ? `"keyboardWillShow"` : `"keyboardWillHide"`})); return true; })()`);
		const read = () => dom(`(() => { const c = root.querySelector(".onyx-chat-composer").getBoundingClientRect(), s = root.querySelector(".onyx-chat-scroll"), a = [...root.querySelectorAll(".onyx-chat-answer")].at(-1).getBoundingClientRect(); return { bottom: Math.round(c.bottom), inner: window.innerHeight, scrollH: s.clientHeight, gap: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight), answerShown: a.bottom <= s.getBoundingClientRect().bottom + 1 }; })()`);
		await dom(`(() => { const s = root.querySelector(".onyx-chat-scroll"); s.scrollTop = s.scrollHeight; s.dispatchEvent(new Event("scroll")); return true; })()`);
		await sleep(200);
		const closed = await read();
		await keyboard(true);
		await sleep(300);
		const open = await read();
		// The composer's bottom edge is 8 to 12 px above the keyboard's top, the transcript is shorter, and it is still scrolled to the newest message.
		const toKeyboard = open.inner - KB - open.bottom;
		t.check(toKeyboard >= 8 && toKeyboard <= 12, `box is ${toKeyboard} px above the keyboard: ${JSON.stringify({ closed, open })}`);
		t.check(open.scrollH < closed.scrollH && open.gap < 4 && open.answerShown, `transcript with the keyboard open: ${JSON.stringify({ closed, open })}`);
		await obs.screenshot("chat-13a-keyboard-open");
		await keyboard(false);
		await sleep(300);
		const after = await read();
		t.check(after.bottom === closed.bottom && after.scrollH === closed.scrollH && after.gap < 4, `after the keyboard closes: ${JSON.stringify({ closed, after })}`);
	});

	// Obsidian 1.16 on Android draws a phone sidebar in a window of its own. Its rule for the drawer there is
	// `body.is-sidebar-web-view.has-native-chrome.is-phone.is-android .workspace-drawer .workspace-drawer-inner { padding-bottom: var(--safe-area-inset-bottom) }`
	// (0 while the native bottom row shows, class `has-native-bottom-bar`), and Android's bottom inset includes the keyboard. So the drawer
	// already ends at the keyboard once the bottom row is gone, a moment after the keyboard event. The box must not be lifted again.
	// Emulation cannot show the native interface, so this sets the same classes and variables on the emulated phone. Needs 1.16's app.css.
	if (mobile) await t.step("keyboard, Android drawer that already ends at the keyboard (Obsidian 1.16): the box is not lifted twice, even when the padding grows after the event", async () => {
		const KB = 300;
		const set = (js) => obs.eval(`(() => { const root = document.querySelector(${JSON.stringify(VIEW)}); const drawer = root.closest(".workspace-drawer"); const inner = drawer.querySelector(".workspace-drawer-inner"); const html = document.documentElement.style, body = document.body.style; ${js} })()`);
		const read = () => dom(`(() => { const c = root.querySelector(".onyx-chat-composer").getBoundingClientRect(); return { bottom: Math.round(c.bottom), inner: window.innerHeight, lift: root.querySelector(".onyx-chat").style.getPropertyValue("--onyx-lift") }; })()`);
		const original = await set(`const was = body.getPropertyValue("--safe-area-inset-bottom"); document.body.classList.add("has-native-chrome", "is-android", "is-sidebar-web-view"); drawer.classList.add("has-native-bottom-bar"); body.setProperty("--safe-area-inset-bottom", "0px"); return was;`);
		try {
			await sleep(200);
			const closed = await read();
			// The keyboard opens: first the event, with the native bottom row still there.
			await set(`html.setProperty("--keyboard-height", "${KB}px"); window.dispatchEvent(new Event("keyboardWillShow")); return true;`);
			await sleep(100);
			const early = await read();
			// Then Obsidian drops the bottom row, and the drawer's padding becomes the inset (the keyboard's height).
			const padding = await set(`drawer.classList.remove("has-native-bottom-bar"); body.setProperty("--safe-area-inset-bottom", "${KB}px"); return getComputedStyle(inner).paddingBottom;`);
			await sleep(400);
			const open = await read();
			if (padding !== `${KB}px`) t.log("skipped the check: this Obsidian has no native Android drawer rule", padding);
			else {
				t.check(early.bottom < closed.bottom && early.lift !== "0px", `the first measure lifts the box (nothing has changed yet): ${JSON.stringify({ closed, early })}`);
				const toKeyboard = open.inner - KB - open.bottom;
				t.check(toKeyboard >= 8 && toKeyboard <= 12 && open.lift === "0px", `box is ${toKeyboard} px above the keyboard, lift ${open.lift}: ${JSON.stringify({ closed, early, open })}`);
				await obs.screenshot("chat-13b-keyboard-open-android-drawer");
			}
			await set(`html.setProperty("--keyboard-height", "0px"); body.setProperty("--safe-area-inset-bottom", "0px"); drawer.classList.add("has-native-bottom-bar"); window.dispatchEvent(new Event("keyboardWillHide")); return true;`);
			await sleep(300);
			const after = await read();
			t.check(after.bottom === closed.bottom && after.lift === "0px", `after the keyboard closes: ${JSON.stringify({ closed, after })}`);
		} finally {
			await set(`document.body.classList.remove("has-native-chrome", "is-android", "is-sidebar-web-view"); drawer.classList.remove("has-native-bottom-bar"); body.setProperty("--safe-area-inset-bottom", ${JSON.stringify(original)}); html.setProperty("--keyboard-height", "0px"); window.dispatchEvent(new Event("keyboardWillHide")); return true;`);
		}
	});

	// A view in another window (a popout stands in for the Android sidebar window) is measured against that window, not the main one.
	if (!mobile) await t.step("keyboard, view in another window: the lift ends the view at the keyboard in that window", async () => {
		const KB = 300;
		await obs.eval(`(async () => { const leaf = app.workspace.openPopoutLeaf({ size: { width: 420, height: 700 } }); await leaf.setViewState({ type: "onyx-chat", active: true }); window.__popout = leaf; return true; })()`);
		try {
			await obs.tab("vault");
			await sleep(1500);
			const r = await obs.eval(`(async () => {
				const el = __popout.view.contentEl, win = el.win;
				document.documentElement.style.setProperty("--keyboard-height", "${KB}px");
				window.dispatchEvent(new Event("keyboardWillShow"));
				const lift = el.style.getPropertyValue("--onyx-lift");
				el.style.setProperty("--onyx-lift", "0px");
				const bottom = el.getBoundingClientRect().bottom;
				return { lift, bottom: Math.round(bottom), popout: win.innerHeight, main: window.innerHeight, otherWindow: win !== window };
			})()`);
			t.check(r.otherWindow && r.popout !== r.main, `the popout is not a window of the same height: ${JSON.stringify(r)}`);
			// The view's bottom is at the bottom of its window, so it must come up by the whole keyboard.
			t.check(r.lift === `${r.bottom - (r.popout - KB)}px` && r.bottom === r.popout, `the lift should be ${KB}px, measured in the popout: ${JSON.stringify(r)}`);
		} finally {
			await obs.eval(`(() => { document.documentElement.style.setProperty("--keyboard-height", "0px"); window.dispatchEvent(new Event("keyboardWillHide")); window.__popout?.detach(); return true; })()`).catch(() => {});
			await obs.tab("vault");
		}
	});

	await t.step("header menu: grouped-by-provider searchable model picker switches the model; effort and 'use for new chats'", async () => {
		await openMenu();
		await shotAll("15-header-menu");
		t.check(await clickMenu("Model:"), "no Model item");
		await sleep(500);
		const list = await obs.eval(`({ count: document.querySelectorAll(".onyx-chat-pick").length, first: document.querySelector(".onyx-chat-pick")?.textContent, ph: document.querySelector(".prompt-input")?.placeholder })`);
		t.check(list.count > 20 && /Search 42 models/.test(list.ph), JSON.stringify(list));
		await shotAll("16-model-picker");
		await obs.eval(`(() => { const i = document.querySelector(".prompt-input"); i.value = "big"; i.dispatchEvent(new Event("input")); return true; })()`);
		await sleep(400);
		const found = await obs.eval(`[...document.querySelectorAll(".onyx-chat-pick")].map((e) => e.textContent)`);
		t.check(found.length >= 1 && /Big/.test(found[0]), `search for "big": ${found}`);
		await shotAll("17-model-picker-search");
		await obs.eval(`(() => { document.querySelector(".onyx-chat-pick").click(); return true; })()`);
		await sleep(600);
		const agent = await obs.eval(`app.plugins.getPlugin('onyx-agent').chat.conversation.agent(app.plugins.getPlugin('onyx-agent').test.ctx).then((a) => ({ model: a.model, level: a.thinkingLevel }))`);
		t.check(agent.model?.provider === "faux-two" && agent.model.modelId === "big", `agent: ${JSON.stringify(agent)}`);

		await openMenu();
		t.check(await clickMenu("Effort:"), "no Effort item");
		await sleep(400);
		await shotAll("18-effort-submenu");
		const levels = await obs.eval(`[...document.querySelectorAll(".menu .menu-item")].map((m) => m.textContent)`);
		t.check(levels.includes("High") && levels.includes("Low"), `effort levels: ${levels}`);
		t.check(await clickMenu("High"), "no High item");
		await sleep(500);
		const level = await obs.eval(`app.plugins.getPlugin('onyx-agent').chat.conversation.agent(app.plugins.getPlugin('onyx-agent').test.ctx).then((a) => a.thinkingLevel)`);
		t.check(level === "high", `effort is ${level}`);

		await openMenu();
		t.check(await clickMenu("Use Big for new chats"), "no 'Use Big for new chats' item");
		await sleep(500);
		const saved = await obs.eval(`({ ...app.plugins.getPlugin('onyx-agent').settings })`);
		t.check(saved.defaultModel?.modelId === "big" && saved.defaultEffort === "high", JSON.stringify(saved));
		await openMenu();
		const again = await obs.eval(`[...document.querySelectorAll(".menu .menu-item")].find((m) => m.textContent.startsWith("Use Big"))?.classList.contains("is-disabled")`);
		t.check(again === true, "the use-for-new-chats item should be disabled once it is the default");
		await closeMenu();
	});

	await t.step("dark theme: a finished turn", async () => {
		await obs.eval(`(() => { app.changeTheme("obsidian"); return true; })()`);
		await sleep(800);
		await dom(`(() => { const s = root.querySelector(".onyx-chat-scroll"); s.scrollTop = 0; return true; })()`);
		await type("A draft in the dark");
		await shotEl("19-dark-finished");
		await type("");
		await obs.eval(`(() => { app.changeTheme("moonstone"); return true; })()`);
		await sleep(500);
	});

	await t.step("disable and enable the plugin: the chat view comes back with the history", async () => {
		const before = await dom(`root.querySelectorAll(".onyx-chat-turn").length`);
		await obs.eval(`(async () => { await app.plugins.disablePlugin("onyx-agent"); await app.plugins.enablePlugin("onyx-agent"); return true; })()`);
		for (let i = 0; !(await obs.eval("!!app.plugins.getPlugin('onyx-agent')?.chat")); i++) {
			t.check(i < 40, "plugin did not come back");
			await sleep(250);
		}
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		await waitFor(`root && root.querySelectorAll(".onyx-chat-turn").length > 0`, "the history to render", 15000);
		const r = await dom(`({ turns: root.querySelectorAll(".onyx-chat-turn").length, last: [...root.querySelectorAll(".onyx-chat-answer")].at(-1).textContent, views: app.workspace.getLeavesOfType("onyx-chat").length })`);
		t.check(r.turns === before && r.last.includes("Recovered after the error") && r.views === 1, `after reload: ${JSON.stringify(r)} (before ${before})`);
		await shotEl("20-after-reload");
	});

	await t.step("Delete Chat…: the confirm text, Cancel keeps the history, Delete & Start Fresh empties it", async () => {
		await obs.eval(SETUP);
		await obs.eval(`window.__connect()`);
		await openMenu();
		t.check(await clickMenu("Delete Chat"), "no Delete Chat item");
		await sleep(500);
		const m = await obs.eval(`({ title: document.querySelector(".modal .modal-title")?.textContent, text: document.querySelector(".modal .modal-content p")?.textContent, buttons: [...document.querySelectorAll(".modal button")].map((b) => b.textContent) })`);
		t.check(m.title === "Delete chat history?" && m.text === "Stops the current response and cancels queued messages. Permanently removes this chat's messages on this device. Your notes stay intact." && m.buttons.includes("Delete & Start Fresh"), JSON.stringify(m));
		await shotAll("21-delete-confirm");
		await obs.eval(`(() => { [...document.querySelectorAll(".modal button")].find((b) => b.textContent === "Cancel").click(); return true; })()`);
		await sleep(300);
		t.check((await dom(`root.querySelectorAll(".onyx-chat-turn").length`)) > 0, "Cancel removed the history");
		await openMenu();
		await clickMenu("Delete Chat");
		await sleep(500);
		await obs.eval(`(() => { [...document.querySelectorAll(".modal button")].find((b) => b.textContent === "Delete & Start Fresh").click(); return true; })()`);
		await waitFor(`root.querySelectorAll(".onyx-chat-turn").length === 0 && root.querySelector(".onyx-chat-empty").style.display !== "none"`, "the fresh chat", 15000);
		await shotEl("22-after-delete");
		// The new conversation is watched: a message works.
		await faux(`f.setResponses([piAi.fauxAssistantMessage([piAi.fauxText("Hello again.")])]); await p.chat.setModel({ provider: "faux", modelId: "model-02" });`);
		await type("hi");
		await send();
		await waitFor(`${settled(1)} && root.querySelector(".onyx-chat-answer").textContent.includes("Hello again")`, "an answer in the fresh chat");
	});
}
