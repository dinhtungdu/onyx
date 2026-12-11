// Photos, files and the open note in the chat, in real Obsidian with a faux model: paste and the paperclip, the limits and their
// messages, a text-only model refusing images (the draft stays), what the model receives, the note chip (drop, comes back on a new
// note, path only), and thumbnails and chips surviving a plugin reload. Runs in desktop and mobile mode.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = ".workspace-leaf-content[data-type='onyx-chat']";

const SETUP = `(() => {
  const p = app.plugins.getPlugin('onyx-agent'), { piAi } = p.test;
  const faux = piAi.fauxProvider({ models: [{ id: "sees", name: "Sees" }, { id: "blind", name: "Blind", input: ["text"] }] });
  p.models.setProvider(faux.provider);
  app.workspace.trigger("onyx:providers-changed");
  window.__faux = faux;
  window.__seen = undefined;
  const root = () => document.querySelector(${JSON.stringify(VIEW)});
  const png = async (w, h, name) => {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d"); x.fillStyle = "#d33"; x.fillRect(0, 0, w / 2, h); x.fillStyle = "#36c"; x.fillRect(w / 2, 0, w / 2, h);
    return new File([await new Promise((r) => c.toBlob(r, "image/png"))], name, { type: "image/png" });
  };
  const pdf = (text, name) => {
    const stream = "BT /F1 18 Tf 10 50 Td (" + text + ") Tj ET";
    const body = "%PDF-1.4\\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\\n4 0 obj<</Length " + stream.length + ">>stream\\n" + stream + "\\nendstream endobj\\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\\ntrailer<</Root 1 0 R/Size 6>>\\n%%EOF";
    return new File([body], name, { type: "application/pdf" });
  };
  const list = (files) => { const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f)); return dt; };
  window.__paste = (files) => { root().querySelector(".onyx-chat-input").dispatchEvent(new ClipboardEvent("paste", { clipboardData: list(files), bubbles: true, cancelable: true })); };
  window.__pick = (files) => { const i = root().querySelector(".onyx-chat-picker-input"); i.files = list(files).files; i.dispatchEvent(new Event("change")); };
  window.__files = { png, pdf, text: (text, name, type = "text/plain") => new File([text], name, { type }) };
  // Headless Obsidian cannot show a native chooser: record how the picker was opened.
  root().querySelector(".onyx-chat-picker-input").click = function () { window.__accept = this.getAttribute("accept"); window.__pickerClicks = (window.__pickerClicks ?? 0) + 1; };
  return true;
})()`;

export default async function (obs, t) {
	const mobile = obs.mobile;
	const dom = (js) => obs.eval(`(() => { const root = document.querySelector(${JSON.stringify(VIEW)}); return ${js}; })()`);
	const waitFor = async (js, what, ms = 20000) => {
		for (const start = Date.now(); ; await sleep(250)) {
			if (await dom(js).catch(() => false)) return;
			t.check(Date.now() - start < ms, `timed out waiting for ${what}`);
		}
	};
	const ensureDrawer = async () => {
		if (!mobile || !(await obs.eval(`app.workspace.rightSplit.collapsed`))) return;
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		await sleep(800);
	};
	const type = (text) => dom(`(() => { const i = root.querySelector(".onyx-chat-input"); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event("input")); return true; })()`);
	const clickSend = () => dom(`(() => { root.querySelector(".onyx-chat-send").click(); return true; })()`);
	const tray = () => dom(`({ shown: root.querySelector(".onyx-chat-tray").style.display !== "none", chips: [...root.querySelectorAll(".onyx-chat-tray .onyx-chat-chip-name")].map((c) => c.textContent), thumbs: [...root.querySelectorAll(".onyx-chat-tray .onyx-chat-thumb")].map((i) => ({ w: i.naturalWidth, h: i.naturalHeight, src: i.src.slice(0, 22) })) })`);
	const problem = () => dom(`root.querySelector(".onyx-chat-notice").style.display === "none" ? "" : root.querySelector(".onyx-chat-notice-text").textContent`);
	const openNote = async (path) => {
		await obs.eval(`(async () => { await app.workspace.getLeaf().openFile(app.vault.getFileByPath(${JSON.stringify(path)})); return true; })()`);
		await sleep(500);
		await ensureDrawer();
	};
	const run = (js) => obs.eval(`(async () => { ${js} return true; })()`);

	await t.step("set up: a faux provider with a model that reads images and one that does not; open Onyx", async () => {
		// Earlier scenarios leave notes open, and the open note shows as a chip. Start with none.
		await obs.eval(`(() => { app.workspace.detachLeavesOfType("markdown"); return true; })()`);
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		await waitFor(`root && root.querySelector(".onyx-chat-input")`, "the chat view");
		await sleep(600);
		await obs.eval(SETUP);
		await run(`const p = app.plugins.getPlugin('onyx-agent'); await p.chat.setModel({ provider: "faux", modelId: "sees" });`);
		await waitFor(`root.querySelector(".onyx-chat-connect").style.display === "none"`, "the provider to show as connected");
		const r = await dom(`({ clip: !!root.querySelector(".onyx-chat-clip"), tray: root.querySelector(".onyx-chat-tray").style.display })`);
		t.check(r.clip && r.tray === "none", JSON.stringify(r));
		t.check((await dom(`root.querySelector(".onyx-chat-send").style.display`)) === "none", "no send button with nothing to send");
	});

	await t.step("the idle box with a note chip is at most 110 px tall, the chip is 28 px and cut only at its 70% / 240 px cap, and the box sits at most 12 px above the drawer row", async () => {
		await openNote("Welcome to Markup.md");
		await sleep(300);
		const m = await dom(`(() => { const box = root.querySelector(".onyx-chat-composer").getBoundingClientRect(), chip = root.querySelector(".onyx-chat-tray .onyx-chat-chip").getBoundingClientRect(), s = getComputedStyle(root.querySelector(".onyx-chat-tray .onyx-chat-chip")), row = document.querySelector(".workspace-drawer.mod-right .workspace-drawer-tab-options"), bar = document.querySelector(".status-bar");
		  return { height: Math.round(box.height), chip: Math.round(chip.height), radius: s.borderTopLeftRadius, width: Math.round(chip.width), cap: Math.round(Math.min(root.querySelector(".onyx-chat-tray").clientWidth * 0.7, 240)), cut: (() => { const n = root.querySelector(".onyx-chat-tray .onyx-chat-chip-name"); return n.scrollWidth > n.clientWidth; })(), toRow: row ? Math.round(row.getBoundingClientRect().top - box.bottom) : null, toStatusBar: bar ? Math.round(bar.getBoundingClientRect().top - box.bottom) : null, sideways: document.documentElement.scrollWidth > window.innerWidth }; })()`);
		t.check(m.height <= 110 && m.chip === 28 && m.radius === "8px" && m.width <= m.cap + 1 && (!m.cut || m.width >= m.cap - 1) && !m.sideways, `box with a note chip: ${JSON.stringify(m)}`);
		const gap = mobile ? m.toRow : m.toStatusBar;
		t.check(gap !== null && gap >= 0 && gap <= 12, `the box is ${gap} px above the ${mobile ? "drawer row" : "status bar"}`);
		await obs.screenshot("attach-idle-note-chip");
		await obs.eval(`(() => { app.workspace.detachLeavesOfType("markdown"); return true; })()`);
		await sleep(500);
		await ensureDrawer();
	});

	await t.step("the paperclip opens the picker: one picker on desktop; on a phone a menu with photo or camera (images) and any file", async () => {
		const click = () => dom(`(() => { root.querySelector(".onyx-chat-clip").click(); return true; })()`);
		await click();
		await sleep(300);
		if (!mobile) {
			const r = await obs.eval(`({ accept: window.__accept ?? null, clicks: window.__pickerClicks })`);
			t.check(r.clicks === 1 && r.accept === null, JSON.stringify(r));
			return;
		}
		const items = await obs.eval(`[...document.querySelectorAll(".menu .menu-item")].map((m) => m.textContent)`);
		t.check(items.join("|") === "Photo or camera|File", `menu: ${items}`);
		await obs.screenshot("attach-00-phone-menu");
		await obs.eval(`(() => { [...document.querySelectorAll(".menu .menu-item")].find((m) => m.textContent === "Photo or camera").click(); return true; })()`);
		await sleep(200);
		let r = await obs.eval(`({ accept: window.__accept, clicks: window.__pickerClicks })`);
		t.check(r.accept === "image/*" && r.clicks === 1, `photo: ${JSON.stringify(r)}`);
		await click();
		await sleep(300);
		await obs.eval(`(() => { [...document.querySelectorAll(".menu .menu-item")].find((m) => m.textContent === "File").click(); return true; })()`);
		await sleep(200);
		r = await obs.eval(`({ accept: window.__accept, clicks: window.__pickerClicks })`);
		t.check(r.accept === null && r.clicks === 2, `file: ${JSON.stringify(r)}`);
		await ensureDrawer();
	});

	await t.step("paste an image: re-encoded as JPEG at most 1600 px, shown as a thumbnail; pick a text file and a PDF: chips", async () => {
		await run(`window.__paste([await window.__files.png(2400, 1200, "image.png")]);`);
		await waitFor(`root.querySelectorAll(".onyx-chat-tray .onyx-chat-thumb").length === 1`, "the pasted image");
		await sleep(300);
		let r = await tray();
		t.check(r.thumbs[0].src.startsWith("data:image/jpeg") && r.thumbs[0].w === 1600 && r.thumbs[0].h === 800, `thumb: ${JSON.stringify(r.thumbs)}`);
		const shown = await dom(`(() => { const i = root.querySelector(".onyx-chat-tray .onyx-chat-thumb").getBoundingClientRect(), c = root.querySelector(".onyx-chat-tray .onyx-chat-chip").getBoundingClientRect(); return [Math.round(i.width), Math.round(i.height), Math.round(c.height)]; })()`);
		t.check(shown.join() === "24,24,28", `thumbnail and chip size: ${shown}`);
		await run(`window.__pick([window.__files.text("# Shopping\\n- milk\\n- eggs", "notes.md", ""), window.__files.pdf("Total 245000 dong", "bill.pdf")]);`);
		await waitFor(`root.querySelectorAll(".onyx-chat-tray .onyx-chat-chip").length === 3`, "the file chips");
		r = await tray();
		t.check(r.chips.join("|") === "Pasted image 1.jpg|notes.md|bill.pdf (text only)", `chips: ${r.chips}`);
		// Attachments alone are enough to send, and they show the Send button.
		t.check((await dom(`root.querySelector(".onyx-chat-send").style.display !== "none" && root.querySelector(".onyx-chat-send").getAttribute("aria-label") === "Send message"`)), "an attachment should show Send");
		t.check((await problem()) === "", `a notice showed: ${await problem()}`);
		t.log("chips:", r.chips.join(", "));
	});

	await t.step("limits: 8 files at most, 20 MB a file, 200 KB of text, UTF-8 only, no empty files, images must decode; each leaves the draft as it was", async () => {
		const before = await tray();
		const refuse = async (files, message) => {
			await run(`window.__pick([${files}]);`);
			await sleep(400);
			const shown = await problem();
			t.check(shown.includes(message), `expected "${message}", got "${shown}"`);
			t.check(JSON.stringify(await tray()) === JSON.stringify(before), "the attachments changed after a refused file");
			t.log(shown);
		};
		const f = `window.__files`;
		await refuse(`${f}.text("x", "a.txt"), ${f}.text("x", "b.txt"), ${f}.text("x", "c.txt"), ${f}.text("x", "d.txt"), ${f}.text("x", "e.txt"), ${f}.text("x", "f.txt")`, "Attach up to 8 files per message.");
		await refuse(`new File([new Uint8Array(20 * 1024 * 1024 + 1)], "big.bin", { type: "application/octet-stream" })`, "big.bin is too large. Maximum file size is 20 MB.");
		await refuse(`${f}.text("a".repeat(200001), "long.txt")`, "long.txt contains too much text. Maximum is 200 KB.");
		await refuse(`new File([new Uint8Array([1, 0, 2])], "x.bin")`, "x.bin is not supported. Attach images, UTF-8 text/code, or PDFs with readable text.");
		await refuse(`new File([new Uint8Array([0xff, 0xfe, 0xfd])], "latin.txt", { type: "text/plain" })`, "latin.txt is not supported.");
		await refuse(`${f}.text("  \\n ", "empty.txt")`, "empty.txt is empty.");
		await refuse(`new File([new Uint8Array([1, 2, 3, 4])], "broken.png", { type: "image/png" })`, "Could not decode image broken.png.");
		await refuse(`new File(["not a pdf"], "scan.pdf", { type: "application/pdf" })`, "scan.pdf has no readable text. Attach images of scanned pages instead.");
		// Exactly 8 fit.
		await run(`window.__pick([${Array.from({ length: 5 }, (_, i) => `window.__files.text("x", "f${i}.txt")`)}]);`);
		await waitFor(`root.querySelectorAll(".onyx-chat-tray .onyx-chat-chip").length === 8`, "8 attachments");
		const full = await tray();
		t.check(full.chips.length === 8 && full.thumbs.length === 1, `tray: ${JSON.stringify(full)}`);
		// Remove the five extra files with their ×.
		for (let i = 0; i < 5; i++) await dom(`(() => { root.querySelector(".onyx-chat-tray .onyx-chat-chip:last-of-type .onyx-chat-chip-remove").click(); return true; })()`);
		const left = await tray();
		t.check(left.chips.join("|") === "Pasted image 1.jpg|notes.md|bill.pdf (text only)" && left.thumbs.length === 1, `after removing: ${JSON.stringify(left)}`);
	});

	await t.step("a model without image input refuses the send with the message and keeps the draft and the attachments", async () => {
		await run(`const p = app.plugins.getPlugin('onyx-agent'); await p.chat.setModel({ provider: "faux", modelId: "blind" });`);
		await type("What is this?");
		await clickSend();
		await waitFor(`root.querySelector(".onyx-chat-notice-text").textContent.includes("does not support images")`, "the refusal");
		const r = await dom(`({ text: root.querySelector(".onyx-chat-notice-text").textContent, draft: root.querySelector(".onyx-chat-input").value, turns: root.querySelectorAll(".onyx-chat-turn").length })`);
		t.check(r.text === "Blind does not support images. Choose a model with image support.", `notice: ${r.text}`);
		t.check(r.draft === "What is this?" && r.turns === 0, `draft/turns: ${JSON.stringify(r)}`);
		const kept = await tray();
		t.check(kept.chips.length === 3 && kept.thumbs.length === 1, `attachments after a refused send: ${JSON.stringify(kept)}`);
		await obs.screenshot("attach-01-refused");
		await run(`const p = app.plugins.getPlugin('onyx-agent'); await p.chat.setModel({ provider: "faux", modelId: "sees" });`);
		// Choosing a model that reads images clears the refusal; the draft is still there.
		await waitFor(`root.querySelector(".onyx-chat-notice").style.display === "none"`, "the refusal to clear");
	});

	await t.step("the note chip: the open note shows, × drops it, a new note brings it back", async () => {
		await openNote("Welcome to Markup.md");
		let r = await tray();
		t.check(r.chips[0] === "Welcome to Markup", `chips: ${r.chips}`);
		await dom(`(() => { root.querySelector(".onyx-chat-chip.is-note .onyx-chat-chip-remove").click(); return true; })()`);
		r = await tray();
		t.check(!r.chips.includes("Welcome to Markup") && r.chips.length === 3, `after ×: ${r.chips}`);
		await openNote("Small rituals.md");
		r = await tray();
		t.check(r.chips[0] === "Small rituals" && r.chips.length === 4, `a new note should bring the chip back: ${r.chips}`);
		await sleep(300);
		await obs.screenshot("attach-02-composer");
	});

	await t.step("send: the model gets the text, the note's path only, the image and the file text with their labels; the bubble shows a thumbnail and chips", async () => {
		const body = await obs.eval(`app.vault.read(app.vault.getFileByPath("Small rituals.md"))`);
		const line = body.split("\n").filter((l) => l.trim().length > 20).sort((a, b) => b.length - a.length)[0];
		t.check(line, "the fixture note has no long line");
		await run(`const { piAi } = app.plugins.getPlugin('onyx-agent').test; window.__faux.setResponses([(context) => { window.__seen = context.messages.filter((m) => m.role === "user").at(-1).content; return piAi.fauxAssistantMessage([piAi.fauxText("It is a red and blue picture, and a total of 245000.")]); }]);`);
		await type("What is this?");
		await clickSend();
		await waitFor(`root.querySelectorAll(".onyx-chat-turn").length === 1 && root.querySelector(".onyx-chat-answer").textContent.includes("245000")`, "the answer");
		const seen = await obs.eval(`window.__seen`);
		t.check(Array.isArray(seen), `content: ${JSON.stringify(seen)?.slice(0, 200)}`);
		const texts = seen.filter((b) => b.type === "text").map((b) => b.text);
		t.check(texts[0] === "What is this?" && texts[1] === "[Open note: Small rituals.md]", `texts: ${JSON.stringify(texts)}`);
		t.check(texts.includes("[Attached image: Pasted image 1.jpg]"), `no image label: ${JSON.stringify(texts)}`);
		t.check(texts.includes("[Attached text file: notes.md]\n# Shopping\n- milk\n- eggs"), `no text file: ${JSON.stringify(texts)}`);
		const pdf = texts.find((x) => x.startsWith("[Extracted PDF text: bill.pdf]\n"));
		t.check(pdf && pdf.includes("Total 245000 dong"), `no PDF text: ${JSON.stringify(texts)}`);
		const images = seen.filter((b) => b.type === "image");
		t.check(images.length === 1 && images[0].mimeType === "image/jpeg" && images[0].data.length > 100, `images: ${JSON.stringify(images).slice(0, 120)}`);
		t.check(!JSON.stringify(seen).includes(line), "the note's text was sent; only its path should be");
		t.log("blocks:", seen.map((b) => (b.type === "image" ? "image/jpeg" : b.text.split("\n")[0])).join(" | "));
		const r = await dom(`({ text: root.querySelector(".onyx-chat-user-text").textContent, thumbs: [...root.querySelectorAll(".onyx-chat-user .onyx-chat-thumb")].map((i) => i.src.slice(0, 22)), chips: [...root.querySelectorAll(".onyx-chat-user .onyx-chat-chip-name")].map((c) => c.textContent), raw: root.querySelector(".onyx-chat-user").textContent.includes("[Attached") || root.querySelector(".onyx-chat-user").textContent.includes("[Open note") })`);
		t.check(r.text === "What is this?" && r.thumbs.length === 1 && r.thumbs[0].startsWith("data:image/jpeg"), JSON.stringify(r));
		t.check(r.chips.join("|") === "Small rituals|notes.md|bill.pdf (text only)" && !r.raw, `bubble: ${JSON.stringify(r)}`);
		// The draft is cleared, and the note chip is back for the next message.
		const after = await dom(`({ draft: root.querySelector(".onyx-chat-input").value })`);
		const tr = await tray();
		t.check(after.draft === "" && tr.chips.join("|") === "Small rituals" && tr.thumbs.length === 0, `after sending: ${JSON.stringify([after, tr])}`);
		await sleep(300);
		await obs.screenshot("attach-03-sent");
	});

	await t.step("an image alone, with no text, can be sent", async () => {
		await run(`const { piAi } = app.plugins.getPlugin('onyx-agent').test; window.__faux.setResponses([piAi.fauxAssistantMessage([piAi.fauxText("Blue and red.")])]); window.__paste([await window.__files.png(40, 40, "tiny.png")]);`);
		await waitFor(`root.querySelectorAll(".onyx-chat-tray .onyx-chat-thumb").length === 1`, "the image");
		await clickSend();
		await waitFor(`root.querySelectorAll(".onyx-chat-turn").length === 2 && root.querySelectorAll(".onyx-chat-answer")[1].textContent.includes("Blue")`, "the second answer");
	});

	await t.step("disable and enable the plugin: thumbnails, chips and the note chip are still in the history", async () => {
		await obs.eval(`(async () => { await app.plugins.disablePlugin("onyx-agent"); await app.plugins.enablePlugin("onyx-agent"); return true; })()`);
		for (let i = 0; !(await obs.eval(`!!app.plugins.getPlugin('onyx-agent')?.chat`)); i++) {
			t.check(i < 40, "plugin did not come back");
			await sleep(250);
		}
		await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
		await waitFor(`root && root.querySelectorAll(".onyx-chat-turn").length === 2`, "the history");
		await sleep(500);
		await ensureDrawer();
		const r = await dom(`({ thumbs: [...root.querySelectorAll(".onyx-chat-user .onyx-chat-thumb")].map((i) => i.src.slice(0, 22)), chips: [...root.querySelector(".onyx-chat-user").querySelectorAll(".onyx-chat-chip-name")].map((c) => c.textContent), text: root.querySelector(".onyx-chat-user-text").textContent })`);
		t.check(r.thumbs.length === 2 && r.thumbs.every((s) => s.startsWith("data:image/jpeg")), `thumbs: ${JSON.stringify(r)}`);
		t.check(r.chips.join("|") === "Small rituals|notes.md|bill.pdf (text only)" && r.text === "What is this?", `chips: ${JSON.stringify(r)}`);
		await obs.screenshot("attach-04-after-reload");
	});
}
