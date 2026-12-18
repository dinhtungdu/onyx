// `npm run screenshots`: makes the phone screenshots in docs/screenshots/ for the README.
//
// It starts the real plugin in Obsidian's mobile mode (390x844 at 2x), fills a throwaway vault with a few demo notes,
// scripts a faux model that is named like a real one (Claude Sonnet 4.5 on GitHub Copilot) and takes one shot per screen.
// Then it lays the shots out, three phones to an image with a caption under each, as HTML pages that agent-browser renders.
//
// Nothing here touches the plugin's code. The faux model, the stub web search and the stub deep-research search come from
// the `--test` build (`plugin.test`, `window.__onyxResearch`), as in the e2e scenarios. Every vault tool call is the real
// tool, running on the demo vault. Port 9335. Run it twice and the images come out byte for byte the same.
// Env: SCREENSHOTS_OUT=<dir> writes the final images somewhere else (default docs/screenshots), SCREENSHOTS_KEEP=1 keeps
// the temp folder (the raw phone shots are in its shots/ folder).
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { repo, startObsidian } from "./lib/obsidian.mjs";

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9335;
const VIEW = ".workspace-leaf-content[data-type='onyx-chat']";
const out = process.env.SCREENSHOTS_OUT ?? join(repo, "docs/screenshots");
const MAX_BYTES = 350 * 1024;

// ----- the demo vault

const NOTES = {
	"Trips/Da Nang trip.md": `---
tags: [travel]
dates: 14 to 18 March
---
# Da Nang trip

Five days on the coast with friends. Flights are booked and the hotel is a short walk from My Khe beach.

## Plan
- **Sat 14**: land at 09:40, check in, walk on the beach
- **Sun 15**: Marble Mountains in the morning, Hoi An old town in the evening
- **Mon 16**: Ba Na Hills, early start to beat the crowds
- **Tue 17**: cooking class at 10:00, free afternoon
- **Wed 18**: coffee at Han Market, flight home at 18:20

## To book
- [ ] Ba Na Hills tickets
- [ ] Cooking class
- [ ] Airport taxi

Things to take are in [[Packing list]]. Books for the flight are in [[Reading list]].
`,
	"Packing list.md": `---
tags: [travel]
---
# Packing list

- Passport and printed booking
- Sunscreen and a hat
- Light rain jacket
- Power adapter
- Swimsuit
- Phone charger and a battery pack
`,
	"Reading list.md": `---
tags: [books]
---
# Reading list

## Now
- The Overstory, Richard Powers (page 212 of 502)

## Next
- Braiding Sweetgrass, Robin Wall Kimmerer
- The Remains of the Day, Kazuo Ishiguro
- A Pattern Language, Christopher Alexander

## Done
- Piranesi, Susanna Clarke
- Klara and the Sun, Kazuo Ishiguro
`,
	"Weekly review.md": `---
tags: [review]
---
# Weekly review

## What went well
- Finished the frame for the [[Garden shed]]
- Booked the flights for March
- Three long walks

## What did not
- Skipped the Thursday review
- Inbox is still at 40

## Next week
- Paint the shed door
- Book Ba Na Hills tickets
- Clear the inbox down to 10
`,
	"Garden shed.md": `---
tags: [project, diy]
status: in progress
---
# Garden shed

A 2 by 3 metre shed at the back of the garden, for tools and the bikes.

## Tasks
- [x] Pour the concrete base
- [x] Build the frame
- [ ] Fit the roof panels
- [ ] Paint the door
- [ ] Add shelves

Progress is logged in [[Weekly review]].
`,
};

// ----- the web pages of the deep-research run. A local server serves them; the saved note's links are rewritten to the
// example domains afterwards, so the Sources list reads like a real one.

const PAGES = {
	weather: {
		title: "Da Nang weather in March",
		url: "https://danangtravelguide.example.com/weather/march",
		body: ["March is dry and warm in Da Nang. Daytime highs average 27 degrees Celsius and nights stay near 20. Rain falls on about six days of the month, usually as a short shower in the evening.", "The UV index is high from 10:00 to 15:00, so plan the beach for early morning or late afternoon."],
	},
	sea: {
		title: "Is the sea warm enough in March?",
		url: "https://seasonsabroad.example.org/da-nang-sea-temperature",
		body: ["The sea at My Khe beach is about 23 degrees in March and mostly calm, so swimming is comfortable for most people.", "Lifeguards are on duty from 06:00 to 18:00 and red flags are rare before the summer typhoon season."],
	},
	crowds: {
		title: "Da Nang hotel prices by month",
		url: "https://tripcompare.example.com/da-nang-hotel-prices",
		body: ["March is shoulder season. Hotels cost about 15 percent less than in July and beaches are quiet on weekdays.", "Crowds build from Easter, so tickets for the big attractions are still easy to book a week ahead."],
	},
	banahills: {
		title: "Ba Na Hills tickets and queues",
		url: "https://banahills-visitor.example.com/tickets",
		body: ["The cable car opens at 08:00. Queues are longest between 10:00 and 13:00 and at weekends, so go on a weekday and arrive at opening.", "The hills are often in fog before 09:00. Bring a light jacket, because the top is about 10 degrees cooler than the coast."],
	},
	hoian: {
		title: "Hoi An lantern night guide",
		url: "https://hoianlocals.example.net/lantern-night",
		body: ["Lantern night is held on the full moon, when the old town switches off its electric lights and the river fills with paper lanterns.", "Go to the Japanese bridge by 18:00 for a good place on the riverbank. Boat rides cost about 150,000 dong for a group."],
	},
	rain: {
		title: "Rainy days in Da Nang: indoor ideas",
		url: "https://danangtravelguide.example.com/rainy-day-ideas",
		body: ["The Museum of Cham Sculpture is a two hour visit and sits close to the river. Han Market has food stalls and coffee under cover.", "Many visitors also book a cooking class or a spa afternoon when a shower sets in."],
	},
};

/** Each planned search: the pages it finds, what the reader pulls out of them, and its follow-up question. */
const SEARCHES = [
	{
		query: "Da Nang weather in March",
		goal: "Temperatures, rain and sea conditions",
		pages: ["weather", "sea"],
		findings: [
			{ text: "March is dry and warm: highs near 27 degrees, about six rainy days, mostly short evening showers.", pages: [1] },
			{ text: "The sea is about 23 degrees and calm enough to swim, with lifeguards from 06:00 to 18:00.", pages: [2] },
		],
		followUps: ["Da Nang rainy day ideas"],
	},
	{
		query: "Da Nang March crowds and hotel prices",
		goal: "How busy and how expensive March is",
		pages: ["crowds"],
		findings: [{ text: "March is shoulder season: hotels cost about 15 percent less than July and crowds only build after Easter.", pages: [1] }],
		followUps: [],
	},
	{
		query: "Ba Na Hills and Hoi An in March",
		goal: "What to book ahead",
		pages: ["banahills", "hoian"],
		findings: [
			{ text: "Ba Na Hills has long queues between 10:00 and 13:00, so go on a weekday and be there at 08:00.", pages: [1] },
			{ text: "Hoi An lantern night falls on the full moon; stand at the Japanese bridge by 18:00.", pages: [2] },
		],
		followUps: [],
	},
	{
		query: "Da Nang rainy day ideas",
		goal: "Indoor options for a wet afternoon",
		pages: ["rain"],
		findings: [{ text: "The Museum of Cham Sculpture and Han Market are the easy indoor options.", pages: [1] }],
		followUps: [],
	},
];
const TITLE = "Da Nang in March";
const ASKED = "What is Da Nang like in March?";
const REPORT_TEXT = `# Ignored title

## Summary
March is dry and warm, with a calm sea for swimming [1][2]. Showers are short [3]. Crowds are light and tickets are easy to book [4][5]. Try the full moon lantern night in Hoi An [6].
`;

// ----- what runs inside Obsidian

/** The faux model, named like a real one on GitHub Copilot. It replaces the real `github-copilot` provider but keeps its sign-in screens. */
const SETUP = `(() => {
	const p = app.plugins.getPlugin("onyx-agent"), { piAi, piDurable, piSchema } = p.test;
	const faux = piAi.fauxProvider({
		provider: "github-copilot", api: "demo-copilot",
		models: [
			{ id: "claude-sonnet-4.5", name: "Claude Sonnet 4.5", input: ["text", "image"] },
			{ id: "gpt-5", name: "GPT-5", input: ["text", "image"] },
		],
	});
	window.__faux = faux;
	window.__tc = (name, args) => piAi.fauxAssistantMessage([piAi.fauxToolCall(name, args)], { stopReason: "toolUse" });
	window.__say = (text) => piAi.fauxAssistantMessage([piAi.fauxText(text)]);
	const real = p.models.getProvider("github-copilot");
	p.models.setProvider({
		...real,
		getModels: () => faux.provider.getModels(),
		getAllModels: () => faux.provider.getAllModels(),
		refreshModels: undefined, filterModels: undefined, filterAllModels: undefined,
		stream: faux.provider.stream, streamSimple: faux.provider.streamSimple,
		// The real sign-in would call GitHub. This one shows a fixed device code and waits to be cancelled.
		auth: { ...real.auth, oauth: { ...real.auth.oauth, login: async (interaction) => {
			interaction.notify({ type: "device_code", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device" });
			await new Promise((_, reject) => interaction.signal.addEventListener("abort", () => reject(new Error("Sign-in cancelled."))));
		} } },
	});
	p.settings.defaultModel = { provider: "github-copilot", modelId: "claude-sonnet-4.5" };
	p.settings.defaultEffort = undefined;
	// The real web_search needs the internet and gives different answers each day. This one has the same name, arguments and output format.
	p.chat.registry.install(piDurable.defineExtension({ name: "web", tools: [piDurable.defineTool({
		name: "web_search",
		description: "Search the web. Returns titles, links and short snippets.",
		parameters: piSchema.obj({ queries: piSchema.arr(piSchema.str()) }),
		replay: "safe",
		async execute(args) {
			const query = args.queries[0];
			return { output: [{ type: "text", text: "## " + query + " (Exa)\\n\\n1. Museum of Cham Sculpture, Da Nang\\n   https://chammuseum.example.org/visit\\n   Open daily 07:00 to 17:00. The largest collection of Cham art in the world, a short walk from the river.\\n\\n2. Han Market: food stalls and coffee under cover\\n   https://danangtravelguide.example.com/han-market\\n   Open from 06:00 to 19:00. Good for a long lunch when it rains." }] };
		},
	})] }));
	return true;
})()`;

const CONNECT = `(async () => {
	const p = app.plugins.getPlugin("onyx-agent");
	await p.credentials.modify("github-copilot", async () => ({ type: "oauth", refresh: "demo", access: "demo", expires: Date.now() + 10 * 365 * 86400000 }));
	app.workspace.trigger("onyx:providers-changed");
	for (let i = 0; (await p.models.getAvailable()).length === 0; i++) { if (i > 40) throw new Error("the demo provider never became available"); await new Promise((r) => setTimeout(r, 250)); }
	return true;
})()`;

/** The deep-research search and the writer, scripted. Pages are read for real from the local server in `base`. */
const RESEARCH = (base) => `(() => {
	const p = app.plugins.getPlugin("onyx-agent"), { piAi } = p.test, f = window.__faux;
	const searches = ${JSON.stringify(SEARCHES)}, followUp = ${JSON.stringify(SEARCHES[3].query)};
	const rs = window.__rs = { gate: undefined, open: undefined, held: false };
	rs.hold = () => { rs.held = true; rs.gate = new Promise((r) => (rs.open = r)); };
	const first = (m) => (typeof m.content === "string" ? m.content : (m.content[0]?.text ?? ""));
	const msg = (...a) => piAi.fauxAssistantMessage(...a);
	const json = (value) => msg([piAi.fauxText(JSON.stringify(value))]);
	const dispatch = async (context) => {
		const last = context.messages.at(-1);
		if (last.role === "toolResult") {
			const saved = first(last).match(/Saved the report to (Research\\/.+?)\\.md:/);
			return msg([piAi.fauxText(saved ? "I saved a cited report to [[" + saved[1] + "|${TITLE}]].\\n\\nMarch is dry and warm, the sea is calm enough to swim, and Ba Na Hills tickets are still easy to get." : "The research did not finish.")]);
		}
		const body = first(last);
		if (body.startsWith("Deep research:")) return msg([piAi.fauxToolCall("deep_research", { topic: body.slice("Deep research:".length).trim() })], { stopReason: "toolUse" });
		if (body.startsWith("Plan web research")) {
			const request = body.match(/<request>([\\s\\S]*?)<\\/request>/)[1];
			if (request.startsWith("Earlier research goal")) return json({ queries: [{ query: followUp, goal: searches[3].goal }] });
			return json({ title: ${JSON.stringify(TITLE)}, queries: searches.slice(0, 3).map((s) => ({ query: s.query, goal: s.goal })) });
		}
		if (body.startsWith("These pages came from")) {
			const query = body.match(/<query>(.*?)<\\/query>/)[1];
			const s = searches.find((x) => x.query === query);
			if (query === followUp && rs.held) {
				rs.held = false;
				await rs.gate;
			}
			return json({ findings: s.findings, followUps: s.followUps });
		}
		if (body.startsWith("Write a research report")) return msg([piAi.fauxText(${JSON.stringify(REPORT_TEXT)})]);
		throw new Error("the demo model got a prompt it does not know: " + body.slice(0, 80));
	};
	rs.script = () => f.setResponses(Array.from({ length: 60 }, () => dispatch));
	window.__onyxResearch = { search: async (query, count) => {
		const s = searches.find((x) => x.query === query);
		return { provider: "demo", results: s.pages.slice(0, count).map((slug) => ({ title: slug, url: ${JSON.stringify(base)} + "/page/" + slug, snippet: "" })) };
	} };
	return true;
})()`;

/**
 * Hides what would make two runs differ or look like a test: toasts, the blinking caret, animations, scrollbars.
 * The fonts are Helvetica-like instead of the machine's wide default.
 */
const QUIET_CSS = `.notice-container, .notice { display: none !important; }
*, *::before, *::after { caret-color: transparent !important; animation: none !important; transition: none !important; scroll-behavior: auto !important; scrollbar-width: none !important; }
.sync-status-icon { display: none !important; }
*::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
body { --font-interface-override: "Nimbus Sans" !important; --font-text-override: "Nimbus Sans" !important; --font-monospace-override: "Noto Sans Mono" !important; }`;

// ----- MAIN

const q = JSON.stringify;
/** Source text of a scripted model turn: a tool call, or a plain answer. */
const tc = (name, args) => `window.__tc(${q(name)}, ${q(args)})`;
const say = (text) => `window.__say(${q(text)})`;

/** A beach at sunset, drawn on a canvas, for the photo in the composer. */
const PHOTO = `(async () => {
	const c = document.createElement("canvas");
	c.width = 1200; c.height = 800;
	const x = c.getContext("2d");
	const sky = x.createLinearGradient(0, 0, 0, 480);
	sky.addColorStop(0, "#3b4a8c"); sky.addColorStop(0.55, "#e0728a"); sky.addColorStop(1, "#ffb86b");
	x.fillStyle = sky; x.fillRect(0, 0, 1200, 480);
	x.fillStyle = "#fff1c9"; x.beginPath(); x.arc(780, 400, 70, 0, Math.PI * 2); x.fill();
	x.fillStyle = "#5a4a7a"; x.beginPath(); x.moveTo(0, 420); x.lineTo(180, 330); x.lineTo(330, 400); x.lineTo(470, 360); x.lineTo(640, 440); x.lineTo(0, 440); x.fill();
	const sea = x.createLinearGradient(0, 430, 0, 640);
	sea.addColorStop(0, "#f09a7a"); sea.addColorStop(1, "#2c5d8f");
	x.fillStyle = sea; x.fillRect(0, 430, 1200, 210);
	x.fillStyle = "rgba(255,240,200,.5)";
	for (let i = 0; i < 9; i++) x.fillRect(700 + i * 8, 440 + i * 20, 160 - i * 14, 5);
	x.fillStyle = "#e8cf9f"; x.fillRect(0, 640, 1200, 160);
	x.fillStyle = "#d4b784"; x.beginPath(); x.moveTo(0, 700); x.quadraticCurveTo(600, 650, 1200, 720); x.lineTo(1200, 800); x.lineTo(0, 800); x.fill();
	const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
	const dt = new DataTransfer();
	dt.items.add(new File([blob], "IMG_2041.jpg", { type: "image/jpeg" }));
	const input = document.querySelector(${q(VIEW)} + " .onyx-chat-picker-input");
	input.files = dt.files;
	input.dispatchEvent(new Event("change"));
	return true;
})()`;

async function main() {
	// The pages of the research run. A browser tab on the phone would show the same text.
	const sockets = new Set();
	const server = createServer((req, res) => {
		const page = PAGES[decodeURIComponent(new URL(req.url, "http://x").pathname).replace("/page/", "")];
		if (!page) return void ((res.statusCode = 404), res.end());
		const paragraphs = [...page.body, ...page.body].map((t) => `<p>${t}</p>`).join("");
		res.setHeader("content-type", "text/html");
		res.end(`<!doctype html><html><head><title>${page.title}</title></head><body><article><h1>${page.title}</h1>${paragraphs}</article></body></html>`);
	});
	server.on("connection", (s) => (sockets.add(s), s.on("close", () => sockets.delete(s))));
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;

	const obs = await startObsidian({ mobile: true, port: PORT });
	const session = `onyx-compose-${PORT}`;
	try {
		const ab = (...args) => run("agent-browser", ["--session", `onyx-${PORT}`, "--cdp", String(PORT), ...args]);
		const dom = (js) => obs.eval(`(() => { const root = document.querySelector(${q(VIEW)}); return ${js}; })()`);
		const waitIn = async (where, js, what, ms = 30000) => {
			for (const start = Date.now(); ; await sleep(250)) {
				if (await where(js).catch(() => false)) return;
				if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
			}
		};
		const waitFor = (js, what, ms) => waitIn(dom, js, what, ms);
		const waitMain = (js, what, ms) => waitIn(obs.eval, js, what, ms);
		const tap = (selector, text) => obs.eval(`(() => { const el = [...document.querySelectorAll(${q(selector)})].find((e) => ${text === undefined ? "true" : `e.textContent.trim() === ${q(text)}`}); if (!el) return false; el.click(); return true; })()`);

		/** One phone shot, once the toasts are gone and everything has settled. */
		const shot = async (name) => {
			await obs.eval(`(() => { document.querySelectorAll(".notice, .notice-container").forEach((e) => e.remove()); document.activeElement?.blur?.(); return true; })()`);
			await sleep(700);
			await obs.screenshot(name);
			console.log(`  shot ${name}`);
		};
		const theme = async (dark) => {
			await obs.eval(`(() => { app.changeTheme(${q(dark ? "obsidian" : "moonstone")}); return true; })()`);
			await sleep(1200);
		};
		/** A phone drawer closes when a note opens, so Onyx is opened again. */
		const ensureDrawer = async () => {
			if (!(await obs.eval(`app.workspace.rightSplit.collapsed`))) return;
			await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
			await sleep(1000);
		};
		const openNote = async (path) => {
			await obs.eval(`(async () => { await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(${q(path)})); return true; })()`);
			await sleep(600);
			await ensureDrawer();
		};
		const freshChat = async () => {
			await ensureDrawer();
			await obs.eval(`(async () => { const p = app.plugins.getPlugin("onyx-agent"); await p.chat.deleteHistory(); await p.chat.setModel({ provider: "github-copilot", modelId: "claude-sonnet-4.5" }); return true; })()`);
			await waitFor(`root.querySelectorAll(".onyx-chat-turn").length === 0 && root.querySelector(".onyx-chat-empty").style.display !== "none"`, "the empty chat");
		};
		const type = (text) => dom(`(() => { const i = root.querySelector(".onyx-chat-input"); i.value = ${q(text)}; i.dispatchEvent(new Event("input")); return true; })()`);
		const clickSend = () => dom(`(() => { root.querySelector(".onyx-chat-send").click(); return true; })()`);
		const scrollEnd = () => dom(`(() => { const s = root.querySelector(".onyx-chat-scroll"); s.scrollTop = s.scrollHeight; return true; })()`);
		const SETTLED = `root.querySelectorAll(".onyx-chat-turn").length === 1 && !root.querySelector(".onyx-chat-work.is-working") && root.querySelector(".onyx-chat-send").getAttribute("aria-label") !== "Stop response" && (root.querySelector(".onyx-chat-answer")?.textContent.length ?? 0) > 20`;
		/** Sends a message with a scripted reply (a list of model turns) and waits until the answer is on screen. */
		const ask = async (text, responses) => {
			await obs.eval(`(() => { window.__faux.setResponses([${responses.join(",")}]); return true; })()`);
			await type(text);
			await clickSend();
			await waitFor(SETTLED, "the answer");
			await sleep(1000);
			await scrollEnd();
		};
		const openWork = () => dom(`(() => { const h = root.querySelector(".onyx-chat-work-head"); if (h.getAttribute("aria-expanded") !== "true") h.click(); return true; })()`);
		/** The card's clock changes every run. This draws a fixed one over it, for the shot only. */
		const clock = (text) => obs.eval(`(() => {
			document.getElementById("demo-clock")?.remove();
			if (${q(text)} === null) return true;
			const el = document.querySelector(${q(VIEW + " .onyx-research-time")});
			const style = Object.assign(document.createElement("style"), { id: "demo-clock" });
			style.textContent = '.onyx-research-time { font-size: 0 !important; } .onyx-research-time::after { content: ${text}; font-size: ' + getComputedStyle(el).fontSize + '; }';
			document.head.append(style);
			return true;
		})()`);

		// ----- set up

		await ab("set", "viewport", "390", "844", "2");
		await obs.eval(`(() => { const s = document.createElement("style"); s.textContent = ${q(QUIET_CSS)}; document.head.append(s); return true; })()`);
		const files = await obs.eval(`(async () => {
			const notes = ${q(NOTES)};
			for (const f of app.vault.getFiles()) await app.vault.delete(f, true);
			for (const f of app.vault.getAllLoadedFiles().filter((f) => f.children && f.path !== "/").sort((a, b) => b.path.length - a.path.length)) await app.vault.delete(f, true);
			for (const [path, body] of Object.entries(notes)) {
				const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
				if (dir && !app.vault.getFolderByPath(dir)) await app.vault.createFolder(dir);
				await app.vault.create(path, body);
			}
			for (let i = 0; i < 40 && !Object.keys(notes).every((p) => app.metadataCache.getFileCache(app.vault.getFileByPath(p))); i++) await new Promise((r) => setTimeout(r, 250));
			return app.vault.getFiles().map((f) => f.path).sort();
		})()`);
		console.log(`demo vault: ${files.join(", ")}`);
		await obs.eval(SETUP);
		await obs.eval(RESEARCH(base));
		await theme(false);

		const openSettings = async () => {
			await obs.eval(`(() => { app.setting.open(); app.setting.openTabById("onyx-agent"); return true; })()`);
			await waitMain(`document.querySelectorAll("[data-provider]").length > 30 && !document.body.innerText.includes("Loading providers")`, "the provider list");
			await sleep(1500);
		};
		const openProvider = async (id) => {
			await tap(`[data-provider=${q(id)}]`);
			await waitMain(`!!document.querySelector(".onyx-providers .onyx-back") && document.querySelector(".onyx-detail-title")?.innerText === "GitHub Copilot"`, "the provider page");
			await sleep(600);
		};
		const closeSettings = async () => {
			await obs.eval(`(() => { app.setting.close(); return true; })()`);
			await sleep(800);
		};

		// ----- 9: sign-in with the device code (nothing is connected yet)

		await openSettings();
		await openProvider("github-copilot");
		await tap(".onyx-providers button.mod-cta");
		await waitMain(`!!document.querySelector(".onyx-providers-code")`, "the device code");
		await sleep(600);
		await shot("signin");
		await tap(".onyx-providers-flow button", "Cancel");
		await sleep(400);
		await closeSettings();

		// ----- 1: the empty chat with the open note

		await obs.eval(CONNECT);
		await freshChat();
		await waitFor(`root.querySelector(".onyx-chat-connect").style.display === "none"`, "the provider to show as connected");
		await openNote("Trips/Da Nang trip.md");
		await sleep(600);
		await shot("empty");

		// ----- 2: an answer that edited a note, with the work row open

		await ask("Tick off the Ba Na Hills tickets, they are booked.", [
			tc("read", { path: "Trips/Da Nang trip.md" }),
			tc("edit", { path: "Trips/Da Nang trip.md", edits: [{ oldText: "- [ ] Ba Na Hills tickets", newText: "- [x] Ba Na Hills tickets" }] }),
			say("Done. I ticked off **Ba Na Hills tickets** in [[Da Nang trip]]. The cooking class and the airport taxi are still to book."),
		]);
		const ticked = await obs.eval(`app.vault.read(app.vault.getFileByPath("Trips/Da Nang trip.md")).then((d) => d.includes("- [x] Ba Na Hills tickets"))`);
		if (!ticked) throw new Error("the edit tool did not tick the box");
		await openWork();
		await sleep(400);
		await scrollEnd();
		await shot("edits");

		// ----- 3: an answer with a list and a link to a note

		await freshChat();
		await openNote("Weekly review.md");
		await ask("Which of my projects still need work?", [
			tc("find_by_tag", { tag: "project" }),
			tc("read", { path: "Garden shed.md" }),
			say("Only one project is still open: [[Garden shed]]. Three tasks are left:\n\n1. Fit the roof panels\n2. Paint the door\n3. Add shelves\n\nYour [[Weekly review]] already plans the door for next week."),
		]);
		await shot("list");

		// ----- 5 and 6: deep research, running and done (and done again in dark mode)

		await freshChat();
		await openNote("Trips/Da Nang trip.md");
		await obs.eval(`(() => { window.__rs.hold(); window.__rs.script(); return true; })()`);
		await dom(`(() => { root.querySelector(".onyx-chat-research").click(); return true; })()`);
		await type(ASKED);
		await clickSend();
		await waitFor(`(() => { const c = root.querySelector(".onyx-research"); return c?.dataset.state === "running" && c.querySelector(".onyx-research-step").textContent === "Reading 1 page for: Da Nang rainy day ideas" && c.querySelector(".onyx-research-count").textContent.startsWith("5 of 24 sources · 3 of 4 searches"); })()`, "the research card to be mid-way");
		await sleep(600);
		await scrollEnd();
		await clock('"0:38 / 5:00"');
		await shot("research-running");
		await clock(null);
		await obs.eval(`(() => { window.__rs.open(); return true; })()`);
		await waitFor(`root.querySelector(".onyx-research")?.dataset.state === "saved" && root.querySelector(".onyx-chat-answer")?.textContent.includes("saved a cited report") && !root.querySelector(".onyx-chat-work.is-working")`, "the research to finish", 60000);
		await sleep(1000);
		await scrollEnd();
		await clock('"1:46"');
		await shot("research-done");
		await theme(true);
		await scrollEnd();
		await clock('"1:46"');
		await shot("research-done-dark");
		await clock(null);
		await theme(false);

		// ----- 7: the saved note, in reading view

		const links = Object.entries(PAGES).map(([slug, page]) => [`${base}/page/${slug}`, page.url]);
		await obs.eval(`(async () => {
			const file = app.vault.getFiles().find((f) => f.path.startsWith("Research/"));
			await app.vault.process(file, (data) => ${q(links)}.reduce((text, [from, to]) => text.replaceAll(from, to), data));
			await app.workspace.getLeaf(false).openFile(file, { state: { mode: "preview" } });
			return true;
		})()`);
		await sleep(2000);
		await obs.eval(`(() => { if (!app.workspace.rightSplit.collapsed) app.workspace.rightSplit.collapse(); document.querySelectorAll(".markdown-preview-view").forEach((e) => (e.scrollTop = 0)); return true; })()`);
		await sleep(1000);
		await shot("note");
		await ensureDrawer();

		// ----- 8 and 10: the provider list and a connected provider's page

		await openSettings();
		// The list goes on below the screen. A fade there hides the half row that would otherwise be cut by the edge.
		const fade = (on) => obs.eval(`(() => { document.querySelector(".onyx-providers").style.maskImage = ${q(on ? "linear-gradient(to bottom, #000 calc(100% - 56px), transparent)" : "")}; return true; })()`);
		await fade(true);
		await shot("providers");
		await fade(false);
		await openProvider("github-copilot");
		await shot("provider");
		await closeSettings();

		// ----- dark mode: photos and files in the composer, and a web search

		await theme(true);
		await freshChat();
		await openNote("Trips/Da Nang trip.md");
		await obs.eval(PHOTO);
		await waitFor(`root.querySelectorAll(".onyx-chat-tray .onyx-chat-thumb").length === 1`, "the photo");
		await type("Which beach is this? Add it to Sunday's plan.");
		await sleep(500);
		await shot("attachments-dark");
		await type("");
		await dom(`(() => { root.querySelectorAll(".onyx-chat-tray .onyx-chat-thumb").forEach((t) => t.closest(".onyx-chat-chip").querySelector(".onyx-chat-chip-remove").click()); return true; })()`);

		await freshChat();
		await ask("Tuesday might be rainy. Any indoor idea near the river?", [
			tc("web_search", { queries: ["indoor things to do in Da Nang when it rains"] }),
			say("Try the **Museum of Cham Sculpture**. It is open daily 07:00 to 17:00 and a short walk from the river, so it fits a rainy morning.\n\nFor lunch, [Han Market](https://danangtravelguide.example.com/han-market) has food stalls and coffee under cover.\n\nWant me to add one of them to Tuesday in [[Da Nang trip]]?"),
		]);
		await shot("web-dark");
		await theme(false);

		// ----- lay the shots out

		const tmp = join(obs.root, "compose");
		mkdirSync(tmp, { recursive: true });
		mkdirSync(out, { recursive: true });
		const images = [
			{ name: "chat", dark: false, phones: [["empty", "Knows your open note"], ["edits", "Edits your notes"], ["list", "Answers with links"]] },
			{ name: "research", dark: false, phones: [["research-running", "Deep research"], ["research-done", "A cited report"], ["note", "Saved as a note"]] },
			{ name: "setup", dark: false, phones: [["providers", "Pick a provider"], ["signin", "Sign in on the phone"], ["provider", "Keys stay on device"]] },
			{ name: "dark", dark: true, phones: [["attachments-dark", "Photos and files"], ["web-dark", "Searches the web"], ["research-done-dark", "Cited deep research"]] },
		];
		const W = 1600, PAD = 24, GAP = 16, PHONE = 506, PH = Math.round((PHONE * 844) / 390), H = 28 + PH + 22 + 54 + 30;
		const report = [];
		for (const image of images) {
			const ink = image.dark ? "#eceff4" : "#1c2027";
			const html = `<!doctype html><html><head><meta charset="utf-8"><style>
				html, body { margin: 0; width: ${W}px; height: ${H}px; background: ${image.dark ? "#101216" : "#eceef1"}; overflow: hidden; }
				body { font-family: "Nimbus Sans", "Helvetica Neue", Arial, sans-serif; display: flex; justify-content: center; gap: ${GAP}px; padding: 28px ${PAD}px 0; box-sizing: border-box; }
				figure { margin: 0; width: ${PHONE}px; }
				.phone { width: ${PHONE}px; height: ${PH}px; border-radius: 36px; overflow: hidden; background: #fff;
					box-shadow: 0 0 0 1px ${image.dark ? "rgba(255,255,255,.16)" : "rgba(0,0,0,.13)"}, 0 14px 34px rgba(0,0,0,${image.dark ? ".55" : ".16"}), 0 2px 8px rgba(0,0,0,${image.dark ? ".4" : ".08"}); }
				.phone img { display: block; width: 100%; height: 100%; }
				figcaption { margin-top: 22px; text-align: center; font-size: 44px; line-height: 54px; font-weight: 700; letter-spacing: -0.3px; color: ${ink}; white-space: nowrap; }
			</style></head><body>${image.phones.map(([shotName, caption]) => `<figure><div class="phone"><img src="${pathToFileURL(join(obs.shots, `${shotName}.png`)).href}"></div><figcaption>${caption}</figcaption></figure>`).join("")}</body></html>`;
			const page = join(tmp, `${image.name}.html`);
			writeFileSync(page, html);
			await run("agent-browser", ["--session", session, "--args", "--no-sandbox", "open", pathToFileURL(page).href]);
			await run("agent-browser", ["--session", session, "set", "viewport", String(W), String(H), "1"]);
			await run("agent-browser", ["--session", session, "eval", `Promise.all([...document.images].map((i) => i.decode())).then(() => document.fonts.ready).then(() => true)`]);
			await sleep(500);
			const raw = join(tmp, `${image.name}-raw.png`);
			await run("agent-browser", ["--session", session, "screenshot", raw]);
			const file = join(out, `${image.name}.png`);
			// Full colour when it fits (palette dither speckles the shadows), fewer colours only when it does not.
			let colors = "full";
			await run("convert", [raw, "-strip", "-define", "png:compression-level=9", file]);
			for (const n of statSync(file).size > MAX_BYTES ? [256, 192, 128, 96, 64] : []) {
				colors = n;
				await run("convert", [raw, "-strip", "-colors", String(n), "-define", "png:compression-level=9", `PNG8:${file}`]);
				if (statSync(file).size <= MAX_BYTES) break;
			}
			const { stdout } = await run("identify", ["-format", "%w x %h", file]);
			const bytes = statSync(file).size;
			if (bytes > MAX_BYTES) throw new Error(`${file} is ${bytes} bytes even with ${colors} colors`);
			report.push(`${file}  ${stdout}  ${(bytes / 1024).toFixed(0)} KB  ${colors === "full" ? "full colour" : `${colors} colors`}`);
		}
		console.log(`\n${report.join("\n")}`);
	} finally {
		await run("agent-browser", ["--session", session, "close"]).catch(() => {});
		await obs.stop();
		for (const s of sockets) s.destroy();
		server.close();
		if (!process.env.SCREENSHOTS_KEEP) rmSync(obs.root, { recursive: true, force: true });
		else console.log(`kept ${obs.root}`);
	}
}

await main();
