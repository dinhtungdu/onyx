// The Onyx settings tab in real Obsidian: provider list and search, API key save and disconnect, the Copilot domain and
// device-code steps, the Anthropic and Codex sign-in ways, and the default model. It also checks the layout promises
// (compact rows, no buttons in rows, no loud red button at rest, a big device code, no sideways scroll). No real sign-in ever completes: each
// flow is cancelled before it can exchange a code, and the call that opens a page (`shell.openExternal` on desktop,
// `window.open` in mobile mode) is replaced to record URLs.
// Desktop: Settings open in a second window; `t1` is the vault (plugin state), `t2` is the settings window (the page).
// Mobile mode (ONYX_E2E_MOBILE=1): one window, and the loopback ways are absent: Anthropic goes straight to copy-code,
// Codex to its device code, and ChatGPT and OpenRouter offer only an API key.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = JSON.stringify;

export default scenario;

async function scenario(obs, t) {
	let current = "t1";
	const at = async (tab, js) => {
		if (current !== tab) {
			await obs.tab(tab);
			current = tab;
		}
		return obs.eval(js);
	};
	const main = (js) => at("t1", js);
	const ui = (js) => at("t2", js);
	const waitFor = async (where, js, what, ms = 20000) => {
		for (const start = Date.now(); ; await sleep(250)) {
			if (await where(js).catch(() => false)) return;
			if (Date.now() - start >= ms) {
				const now = await ui(`document.querySelector(".onyx-providers")?.innerText ?? ""`).catch(() => "");
				t.check(false, `timed out waiting for ${what}. The page said: ${now.replace(/\n+/g, " | ").slice(0, 400)}`);
			}
		}
	};
	const shot = async (name, tab = "t2") => {
		if (current !== tab) {
			await obs.tab(tab);
			current = tab;
		}
		// No page may scroll sideways, on a phone or in a narrow window.
		const wide = await ui(`[document.querySelector(".onyx-providers"), document.querySelector(".onyx-providers")?.parentElement, document.documentElement].filter((e) => e && e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName)`);
		t.check(wide.length === 0, `${name} scrolls sideways: ${wide}`);
		return obs.screenshot(name);
	};
	const viewport = (w, h) => run("agent-browser", ["--session", `onyx-${obs.port}`, "--cdp", String(obs.port), "set", "viewport", String(w), String(h)]);

	const click = (selector, text) =>
		ui(`(() => { const el = [...document.querySelectorAll(${q(selector)})].find((e) => ${text === undefined ? "true" : `e.textContent.trim() === ${q(text)} || e.querySelector(".onyx-row-name")?.textContent === ${q(text)}`}); if (!el) return false; el.click(); return true; })()`);
	const clickOrFail = async (selector, text) => t.check(await click(selector, text), `no ${selector}${text ? ` "${text}"` : ""} to click`);
	const text = (selector) => ui(`document.querySelector(${q(selector)})?.innerText ?? null`);
	const page = () => text(".onyx-providers");
	const rowDesc = (id) => ui(`document.querySelector('[data-provider=${q(id)}] .onyx-row-sub')?.innerText ?? null`);
	const typeInto = (selector, value) =>
		ui(`(() => { const i = document.querySelector(${q(selector)}); i.focus(); i.value = ${q(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
	const opened = () => main("window.__opened.slice()");
	const credentials = async () => (await main(`app.loadLocalStorage("onyx-credentials")`)) ?? {};
	// The harness and Obsidian run on the same machine, so a port Obsidian listens on answers here.
	const connect = (port) =>
		new Promise((resolve) => {
			const s = net.connect(port, "127.0.0.1");
			s.once("connect", () => (s.destroy(), resolve(true)));
			s.once("error", () => resolve(false));
		});
	const portOf = (url) => Number(new URL(new URL(url).searchParams.get("redirect_uri")).port);
	const openProvider = async (id) => {
		if (!(await ui(`!!document.querySelector("[data-provider]")`))) await backToList();
		await clickOrFail(`[data-provider=${q(id)}]`);
		const name = await main(`app.plugins.getPlugin('onyx-agent').models.getProvider(${q(id)}).name`);
		await waitFor(ui, `!!document.querySelector(".onyx-providers .onyx-back") && document.querySelector(".onyx-detail-title")?.innerText === ${q(name)}`, `${id} page`);
	};
	const backToList = async () => {
		await clickOrFail(".onyx-providers .onyx-back");
		await waitFor(ui, `!!document.querySelector("[data-provider]") && !document.body.innerText.includes("Loading providers")`, "provider list");
	};

	const mobile = obs.mobile;
	const noOAuth = async (id) => {
		await openProvider(id);
		const heading = await page();
		t.check(!(await ui(`!!document.querySelector(".onyx-providers button.mod-cta")`)) && !/Sign in|Sign In/.test(heading), `${id} offers a sign-in: ${heading}`);
		t.check(await ui(`!!document.querySelector('.onyx-providers input[type="password"]')`), `${id} has no API key field`);
		await shot(`${id}-api-key-only`);
		await backToList();
	};

	await t.step("open the Onyx settings tab and list providers from plugin.models", async () => {
		if (mobile) await viewport(390, 844).catch((e) => t.log("viewport:", e.message)); // a phone-size window for every shot
		await main(`(() => {
			window.__opened = [];
			window.__changed = 0;
			${mobile ? `window.open = (url) => { window.__opened.push(url); return null; };` : `require("electron").shell.openExternal = async (url) => { window.__opened.push(url); };`}
			app.workspace.on("onyx:providers-changed", () => window.__changed++);
			app.setting.open();
			app.setting.openTabById("onyx-agent");
			return true;
		})()`);
		await sleep(1500);
		await waitFor(ui, `document.querySelectorAll("[data-provider]").length > 30 && !document.body.innerText.includes("Loading providers")`, "the provider list");
		const n = await ui(`document.querySelectorAll("[data-provider]").length`);
		const expected = await main(`app.plugins.getPlugin('onyx-agent').models.getProviders().length`);
		t.check(n === expected, `${n} rows for ${expected} providers`);
		const body = await page();
		t.check(body.includes("Connected") && body.includes("Not configured"), "groups missing");
		t.check((await rowDesc("anthropic")) === "Subscription sign-in · API key", `anthropic subtitle: ${await rowDesc("anthropic")}`);
		t.check((await rowDesc("groq")) === "API key", `groq subtitle: ${await rowDesc("groq")}`);
		for (const id of ["openai", "openrouter"]) {
			const sub = await rowDesc(id);
			t.check(mobile ? sub === "API key" : /sign-in · API key$/i.test(sub), `${id} subtitle: ${sub}`);
		}
		t.check((await rowDesc("github-copilot")) === "Subscription sign-in · API key", `copilot subtitle: ${await rowDesc("github-copilot")}`);
		t.log(`${n} providers; anthropic: "${await rowDesc("anthropic")}", groq: "${await rowDesc("groq")}"`);
		// Layout promises of the list: compact rows, no buttons in a row, an icon and chevron on each, and on a phone six rows on the first screen.
		await waitFor(ui, `document.querySelector(".onyx-providers").innerText.includes("Connect a provider below first.")`, "the Chat group hint");
		const heights = await ui(`[...document.querySelectorAll("[data-provider]")].map((e) => e.getBoundingClientRect().height)`);
		t.check(Math.max(...heights) <= 56 && Math.min(...heights) >= 44, `provider row heights ${Math.min(...heights)}..${Math.max(...heights)}`);
		t.check(!(await ui(`!!document.querySelector("[data-provider] button, [data-provider] input")`)), "a provider row holds a button or input");
		t.check((await ui(`document.querySelectorAll("[data-provider] .onyx-row-icon svg").length`)) === n, "a row has no icon");
		t.check((await ui(`document.querySelectorAll("[data-provider] .onyx-row-chevron svg").length`)) === n, "a row has no chevron");
		t.check(!(await ui(`!!document.querySelector("select.onyx-providers-model")`)), "the model select shows with nothing connected");
		const visible = await ui(`[...document.querySelectorAll("[data-provider]")].filter((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }).length`);
		t.log(`rows ${Math.min(...heights).toFixed(0)}..${Math.max(...heights).toFixed(0)} px tall; ${visible} fully visible on the first screen`);
		if (mobile) t.check(visible >= 6, `only ${visible} provider rows on the first phone screen`);
		await shot("01-provider-list");
	});

	await t.step("search narrows the list", async () => {
		await typeInto('.onyx-providers input[type="search"]', "gro");
		await sleep(300);
		const ids = await ui(`[...document.querySelectorAll("[data-provider]")].map((e) => e.dataset.provider)`);
		t.check(ids.includes("groq") && ids.length < 5, `search "gro" matched ${ids}`);
		await shot("02-search");
		await typeInto('.onyx-providers input[type="search"]', "zzzz");
		await sleep(300);
		t.check((await page()).includes("No matching providers"), "no empty message");
		await typeInto('.onyx-providers input[type="search"]', "");
		await sleep(300);
	});

	await t.step("a row is the tap target: it is focusable and Enter opens it", async () => {
		t.check((await ui(`document.querySelector("[data-provider=groq]").tabIndex`)) === 0, "the row is not focusable");
		await ui(`(() => { const row = document.querySelector("[data-provider=groq]"); row.focus(); row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); return true; })()`);
		await waitFor(ui, `document.querySelector(".onyx-detail-title")?.innerText === "Groq"`, "Enter to open the page");
		await backToList();
	});

	await t.step("save a fake API key: groq moves to Connected, the key is in the vault's local storage, the chat view is told", async () => {
		await openProvider("groq");
		await shot("03-groq-detail");
		await typeInto('.onyx-providers input[type="password"]', "gsk_fake_key_for_e2e");
		t.check(await ui(`document.querySelector(".onyx-keyrow button").classList.contains("mod-cta")`), "Save is not the primary button while the field has text");
		await clickOrFail(".onyx-keyrow button", "Save");
		await waitFor(ui, `document.querySelector(".onyx-providers").innerText.includes("API key saved")`, "API key saved");
		t.check((await main(`!!app.loadLocalStorage("onyx-credentials")`)) === true, "no credentials in the vault's local storage");
		t.check((await credentials()).groq?.key === "gsk_fake_key_for_e2e", "the key is not in local storage");
		t.check((await main("window.__changed")) === 1, `providers-changed fired ${await main("window.__changed")} times`);
		t.check(!(await ui(`document.querySelector('.onyx-providers input[type="password"]')?.value ?? ""`)), "the key field still holds the key");
		await shot("04-groq-saved");
		await backToList();
		const order = await ui(`[...document.querySelectorAll(".onyx-providers .setting-group .setting-item")].map((e) => e.classList.contains("setting-item-heading") ? "#" + e.innerText.trim() : e.dataset.provider)`);
		const at = order.indexOf("groq");
		t.check(order.indexOf("#Connected") < at && at < order.indexOf("#Not configured"), `groq sits at ${at}; order head: ${order.slice(0, 4)}`);
		t.check((await rowDesc("groq")) === "API key saved", `groq subtitle: ${await rowDesc("groq")}`);
		await shot("05-groq-connected");
	});

	await t.step("disconnect asks first, cancel keeps the key, confirm removes it", async () => {
		await openProvider("groq");
		t.check(!(await ui(`!!document.querySelector(".onyx-providers button.mod-warning, .onyx-providers .onyx-providers-confirm")`)), "a warning button or confirm box shows before Disconnect is tapped");
		const danger = await ui(`(() => { const e = document.querySelector(".onyx-danger"); return { text: e.innerText.trim(), tag: e.tagName, tab: e.tabIndex, buttons: e.querySelectorAll("button").length }; })()`);
		t.check(danger.text === "Disconnect" && danger.tag === "DIV" && danger.tab === 0 && danger.buttons === 0, `disconnect row: ${JSON.stringify(danger)}`);
		await clickOrFail(".onyx-danger");
		const message = await text(".onyx-providers-confirm");
		t.check(
			message.includes("Removes this provider's credential from this device. Other providers and chat history stay unchanged. This does not cancel your subscription."),
			`confirm text: ${message}`,
		);
		await shot("06-disconnect-confirm");
		t.check((await ui(`document.querySelectorAll(".onyx-providers-confirm button.mod-warning").length`)) === 1, "no warning button in the confirm");
		await clickOrFail(".onyx-providers-confirm button", "Cancel");
		t.check((await credentials()).groq !== undefined, "cancel removed the key");
		t.check(!(await ui(`!!document.querySelector(".onyx-providers-confirm")`)), "the confirm stayed after Cancel");
		await clickOrFail(".onyx-danger");
		await clickOrFail(".onyx-providers-confirm button", "Disconnect");
		await waitFor(ui, `!document.querySelector(".onyx-providers").innerText.includes("API key saved")`, "disconnect");
		t.check((await credentials()).groq === undefined, "the key is still stored");
		t.check((await main("window.__changed")) === 2, `providers-changed fired ${await main("window.__changed")} times`);
		await backToList();
		t.check((await rowDesc("groq")) === "API key", `groq subtitle after disconnect: ${await rowDesc("groq")}`);
	});

	await t.step("Copilot: the domain step is clear, then GitHub's device code, then cancel", async () => {
		await openProvider("github-copilot");
		await clickOrFail(".onyx-providers button.mod-cta");
		await waitFor(ui, `!!document.querySelector(".onyx-providers-prompt input")`, "the domain prompt");
		const flow = await text(".onyx-providers-flow");
		t.check(flow.includes("Your input is needed.") && !flow.includes("Waiting for sign-in"), `flow text: ${flow}`);
		t.check(flow.includes("blank for github.com"), `prompt text: ${flow}`);
		await shot("07-copilot-domain");
		// While this runs, a second credential operation is refused.
		const busy = await main(`app.setting.activeTab.manager.disconnect("anthropic")`);
		t.check(busy === "Another provider operation is running.", `second operation: ${busy}`);
		await clickOrFail(".onyx-actions button.mod-cta", "Continue");
		await waitFor(ui, `!!document.querySelector(".onyx-providers-code")`, "GitHub's device code (needs the network)", 40000);
		const code = await text(".onyx-providers-code");
		t.check(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code), `device code: ${code}`);
		const codeSize = await ui(`parseFloat(getComputedStyle(document.querySelector(".onyx-providers-code")).fontSize)`);
		t.check(codeSize >= 22, `device code font is ${codeSize}px`);
		const buttons = await ui(`[...document.querySelectorAll(".onyx-providers-buttons button")].map((b) => ({ text: b.innerText, cta: b.classList.contains("mod-cta"), h: Math.round(b.getBoundingClientRect().height), w: Math.round(b.getBoundingClientRect().width) }))`);
		t.check(buttons.length === 2 && buttons[0].text === "Copy code" && !buttons[0].cta && buttons[1].cta && buttons[1].text === "Open github.com", `device buttons: ${JSON.stringify(buttons)}`);
		t.check(buttons.every((b) => b.h === 36) && Math.abs(buttons[0].w - buttons[1].w) <= 2, `device buttons are not equal 36 px buttons: ${JSON.stringify(buttons)}`);
		const actions = await ui(`[...document.querySelectorAll(".onyx-providers-flow .onyx-actions button")].map((x) => x.innerText + ":" + x.classList.contains("mod-cta"))`);
		t.check(actions.length === 1 && actions[0] === "Cancel:false", `flow actions: ${actions}`);
		t.check((await opened()).length === 0, "the browser opened before the user asked");
		t.check((await text(".onyx-providers-status")) === "Waiting for sign-in…", `status next to the code: ${await text(".onyx-providers-status")}`);
		await shot("08-copilot-device-code");
		await clickOrFail(".onyx-providers-event button.mod-cta", "Open github.com");
		await waitFor(main, `window.__opened.length === 1`, "the verification page opening");
		t.check((await opened())[0].startsWith("https://github.com/login/device"), `opened ${(await opened())[0]}`);
		await waitFor(ui, `document.querySelector(".onyx-providers-status")?.innerText.includes("Waiting for sign-in")`, "the waiting status");
		await shot("09-copilot-waiting");
		await viewport(390, 844).catch((e) => t.log("viewport:", e.message));
		await sleep(500);
		await shot("10-copilot-device-code-phone");
		if (!mobile) await viewport(1280, 800).catch(() => {});
		await clickOrFail(".onyx-providers-flow button", "Cancel");
		await waitFor(ui, `!document.querySelector(".onyx-providers-flow") && !!document.querySelector(".onyx-providers button.mod-cta")`, "the sign-in button back");
		t.check(!(await page()).includes("cancelled"), "cancel showed an error");
		t.check((await credentials())["github-copilot"] === undefined, "a Copilot credential was saved");
		t.log("device code shown:", code);
		await backToList();
	});

	await t.step(mobile ? "Anthropic (mobile): no method choice, straight to the paste-the-code step, link recorded, no port opened" : "Anthropic: select prompt, browser path opens a loopback port and a paste box, cancel closes it", async () => {
		await main("(window.__opened.length = 0, true)");
		await openProvider("anthropic");
		await clickOrFail(".onyx-providers button.mod-cta");
		if (mobile) {
			await waitFor(ui, `!!document.querySelector(".onyx-providers-prompt input")`, "the paste box");
			t.check((await ui(`document.querySelectorAll(".onyx-providers-option").length`)) === 0, "a login method choice was shown");
			await waitFor(main, `window.__opened.length === 1`, "the sign-in page opening");
			const url = (await opened())[0];
			t.check(url.startsWith("https://claude.ai/oauth/authorize"), `opened ${url}`);
			t.check(new URL(url).searchParams.get("redirect_uri") === "https://platform.claude.com/oauth/code/callback", `redirect_uri: ${new URL(url).searchParams.get("redirect_uri")}`);
			t.check(!(await connect(53692)), "something listens on 53692");
			const flow = await text(".onyx-providers-flow");
			t.check(flow.includes("paste it here"), `flow text: ${flow}`);
			await shot("12-anthropic-paste-code");
			await clickOrFail(".onyx-providers-flow button", "Cancel");
			await waitFor(ui, `!document.querySelector(".onyx-providers-flow")`, "cancel");
			t.check((await credentials()).anthropic === undefined, "an Anthropic credential was saved");
			await backToList();
			return;
		}
		await waitFor(ui, `document.querySelectorAll(".onyx-providers-option").length === 2`, "the login method choice");
		await shot("11-anthropic-select");
		await clickOrFail(".onyx-providers-option", "Browser login (default)");
		await waitFor(ui, `!!document.querySelector(".onyx-providers-prompt input")`, "the paste box");
		await waitFor(main, `window.__opened.length === 1`, "the sign-in page opening");
		const url = (await opened())[0];
		t.check(url.startsWith("https://claude.ai/oauth/authorize"), `opened ${url}`);
		const port = portOf(url);
		t.check(await connect(port), `nothing listens on ${port}`);
		t.log(`callback port ${port}${port === 53692 ? " (preferred)" : " (fallback)"}, listening`);
		const flow = await text(".onyx-providers-flow");
		t.check(flow.includes("Waiting for sign-in"), `status: ${flow}`);
		await shot("12-anthropic-browser");
		await clickOrFail(".onyx-providers-flow button", "Cancel");
		await waitFor(main, `true`, "main");
		for (let i = 0; await connect(port); i++) {
			t.check(i < 20, `port ${port} still listens after cancel`);
			await sleep(250);
		}
		t.check((await credentials()).anthropic === undefined, "an Anthropic credential was saved");
		t.log(`port ${port} closed after cancel`);
		await backToList();
	});

	if (!mobile) await t.step("Codex: browser path listens on 1455 and cancel closes it", async () => {
		await main("(window.__opened.length = 0, true)");
		t.check(!(await connect(1455)), "1455 is busy before the test");
		await openProvider("openai-codex");
		await clickOrFail(".onyx-providers button.mod-cta");
		await waitFor(ui, `document.querySelectorAll(".onyx-providers-option").length === 2`, "the login method choice");
		await shot("13-codex-select");
		await clickOrFail(".onyx-providers-option", "Browser login (default)");
		await waitFor(ui, `!!document.querySelector(".onyx-providers-prompt input")`, "the paste box");
		await waitFor(main, `window.__opened.length === 1`, "the sign-in page opening");
		t.check((await opened())[0].includes("auth.openai.com"), `opened ${(await opened())[0]}`);
		t.check(await connect(1455), "nothing listens on 1455");
		await shot("14-codex-browser");
		await clickOrFail(".onyx-providers-flow button", "Cancel");
		await waitFor(ui, `!document.querySelector(".onyx-providers-flow")`, "cancel");
		for (let i = 0; await connect(1455); i++) {
			t.check(i < 20, "1455 still listens after cancel");
			await sleep(250);
		}
		t.log("1455 listened while waiting, closed after cancel");
		await backToList();
	});

	if (mobile) await t.step("Codex (mobile): no method choice, OpenAI's real device code, no port opened, cancel", async () => {
		await main("(window.__opened.length = 0, true)");
		await openProvider("openai-codex");
		await clickOrFail(".onyx-providers button.mod-cta");
		await waitFor(ui, `!!document.querySelector(".onyx-providers-code") || !!document.querySelector(".onyx-providers-error")`, "Codex's device code or an error (needs the network)", 40000);
		t.check((await ui(`document.querySelectorAll(".onyx-providers-option").length`)) === 0, "a login method choice was shown");
		t.check(!(await connect(1455)), "something listens on 1455");
		const code = await ui(`document.querySelector(".onyx-providers-code")?.innerText ?? null`);
		if (code === null) t.log("no device code (the server said):", await text(".onyx-providers-error"));
		else {
			t.check(/^[A-Z0-9]{4}-[A-Z0-9]{4,5}$/.test(code), `device code: ${code}`);
			t.check((await opened()).length === 0, "the browser opened before the user asked");
			await shot("14-codex-device-code");
			await clickOrFail(".onyx-providers-event button.mod-cta");
			await waitFor(main, `window.__opened.length === 1`, "the verification page opening");
			t.check((await opened())[0].startsWith("https://auth.openai.com/codex/device"), `opened ${(await opened())[0]}`);
			await clickOrFail(".onyx-providers-flow button", "Cancel");
			await waitFor(ui, `!document.querySelector(".onyx-providers-flow")`, "cancel");
			t.log("device code shown:", code);
		}
		t.check((await credentials())["openai-codex"] === undefined, "a Codex credential was saved");
		await backToList();
	});

	if (mobile) await t.step("ChatGPT and OpenRouter offer only an API key on Android", async () => {
		await noOAuth("openai");
		await noOAuth("openrouter");
	});

	if (mobile) await t.step("Google Vertex: the API key goes straight in, with no method choice and no file ways", async () => {
		await openProvider("google-vertex");
		await typeInto('.onyx-providers input[type="password"]', "fake_vertex_key_for_e2e");
		await clickOrFail(".onyx-keyrow button", "Save");
		await waitFor(ui, `document.querySelector(".onyx-providers").innerText.includes("API key saved")`, "API key saved");
		t.check((await ui(`document.querySelectorAll(".onyx-providers-option").length`)) === 0, "a method choice was shown");
		t.check((await credentials())["google-vertex"]?.key === "fake_vertex_key_for_e2e", "the key is not stored");
		await backToList();
	});

	if (!mobile) await t.step("a busy port 1455 shows a plain error for ChatGPT and falls back to the paste box for Codex", async () => {
		await main(`(() => { window.__blocker = require("node:net").createServer(); return new Promise((resolve) => window.__blocker.listen(1455, "127.0.0.1", () => resolve(true))); })()`);
		try {
			await main("(window.__opened.length = 0, true)");
			await openProvider("openai");
			await clickOrFail(".onyx-providers button.mod-cta");
			await waitFor(ui, `!!document.querySelector(".onyx-providers-error")?.innerText`, "the port error");
			const error = await text(".onyx-providers-error");
			t.check(/Port 1455 is in use/.test(error), `error: ${error}`);
			t.log("ChatGPT:", error);
			await shot("15-chatgpt-port-busy");
			await backToList();

			await openProvider("openai-codex");
			await clickOrFail(".onyx-providers button.mod-cta");
			await waitFor(ui, `document.querySelectorAll(".onyx-providers-option").length === 2`, "the login method choice");
			await clickOrFail(".onyx-providers-option", "Browser login (default)");
			await waitFor(ui, `!!document.querySelector(".onyx-providers-prompt input")`, "the paste box");
			t.log("Codex with 1455 busy: no error, paste box shown");
			await shot("16-codex-port-busy");
			await clickOrFail(".onyx-providers-flow button", "Cancel");
			await waitFor(ui, `!document.querySelector(".onyx-providers-flow")`, "cancel");
			await backToList();
		} finally {
			await main(`new Promise((resolve) => window.__blocker.close(() => resolve(true)))`);
		}
	});

	await t.step("default model and effort save, the open chat keeps its model, a new chat starts on the default", async () => {
		const ctxModel = `(async () => { const p = app.plugins.getPlugin('onyx-agent'); const a = await p.chat.conversation.agent(p.test.ctx); return { model: a.model, effort: a.thinkingLevel }; })()`;
		const ids = await main(`(async () => {
			const p = app.plugins.getPlugin('onyx-agent');
			await p.credentials.modify("groq", async () => ({ type: "api_key", key: "gsk_fake" }));
			const models = p.models.getModels("groq");
			await p.chat.setModel({ provider: "groq", modelId: models[0].id });
			return models.map((m) => ({ id: m.id, name: m.name }));
		})()`);
		t.check(ids.length >= 2, "groq has fewer than two models");
		const before = await main(ctxModel);
		t.check(before.model?.modelId === ids[0].id, `open chat model: ${JSON.stringify(before)}`);
		await main(`(app.setting.activeTab.display(), true)`);
		await waitFor(ui, `!!document.querySelector("select.onyx-providers-model option[value='0']")`, "the model list");
		const groups = await ui(`[...document.querySelectorAll("select.onyx-providers-model optgroup")].map((g) => g.label)`);
		t.check(groups.includes("Groq"), `groups: ${groups}`);
		await shot("17-default-model");
		const target = ids[1];
		const picked = await ui(`(() => {
			const s = document.querySelector("select.onyx-providers-model");
			const o = [...s.querySelectorAll("optgroup[label='Groq'] option")].find((o) => o.textContent === ${q(target.name)});
			s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); return true;
		})()`);
		t.check(picked, "could not pick a model");
		const levels = await ui(`[...document.querySelectorAll("select.onyx-providers-effort option")].map((o) => o.value)`);
		t.log("effort options:", levels.join(", "));
		const effort = levels.find((l) => l && l !== "off");
		if (effort) {
			await ui(`(() => { const s = document.querySelector("select.onyx-providers-effort"); s.value = ${q(effort)}; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
		}
		await sleep(500);
		await shot("18-default-model-chosen");
		const saved = JSON.parse(readFileSync(join(obs.plugin, "data.json"), "utf8"));
		t.check(saved.defaultModel?.provider === "groq" && saved.defaultModel?.modelId === target.id, `data.json: ${JSON.stringify(saved)}`);
		if (effort) t.check(saved.defaultEffort === effort, `effort in data.json: ${saved.defaultEffort}`);
		const same = await main(ctxModel);
		t.check(same.model?.modelId === before.model.modelId, `the open chat changed to ${JSON.stringify(same)}`);
		await main(`app.plugins.getPlugin('onyx-agent').chat.deleteHistory().then(() => true)`);
		const fresh = await main(ctxModel);
		t.check(fresh.model?.provider === "groq" && fresh.model?.modelId === target.id, `new chat model: ${JSON.stringify(fresh)}`);
		if (effort) t.check(fresh.effort === effort, `new chat effort: ${fresh.effort}`);
		t.log(`open chat stayed on ${before.model.modelId}; new chat started on ${fresh.model.modelId}${effort ? ` at ${fresh.effort}` : ""}`);
	});
}
