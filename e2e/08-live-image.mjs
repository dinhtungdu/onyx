// A live Copilot model that reads images describes a picture pasted into the chat, sent through the composer. Same auth rules
// as 03-live-copilot.mjs: only the `github-copilot` entry of ~/.pi/agent/auth.json, written only to the test vault's local
// storage and removed afterwards. Skip with ONYX_E2E_LIVE=0.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = ".workspace-leaf-content[data-type='onyx-chat']";

export default async function (obs, t) {
	if (process.env.ONYX_E2E_LIVE === "0") return t.log("skipped (ONYX_E2E_LIVE=0)");
	let entry;
	try {
		entry = JSON.parse(readFileSync(join(homedir(), ".pi/agent/auth.json"), "utf8"))["github-copilot"];
	} catch {}
	if (!entry) return t.log("skipped: no github-copilot entry in ~/.pi/agent/auth.json");
	await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", { "github-copilot": ${JSON.stringify(entry)} }); return true; })()`);
	try {
		await t.step("a Copilot model that reads images reads the text in a pasted picture", async () => {
			const dom = (js) => obs.eval(`(() => { const root = document.querySelector(${JSON.stringify(VIEW)}); return ${js}; })()`);
			const model = await obs.eval(`(async () => {
			  const p = app.plugins.getPlugin('onyx-agent');
			  await p.models.refresh({ providers: ["github-copilot"] }).catch(() => {});
			  const avail = await p.models.getAvailable("github-copilot");
			  const pick = avail.find((m) => /haiku/i.test(m.id) && m.input.includes("image")) ?? avail.find((m) => m.input.includes("image"));
			  if (!pick) return { error: "no image-capable github-copilot model" };
			  await p.chat.setModel({ provider: "github-copilot", modelId: pick.id });
			  app.workspace.trigger("onyx:providers-changed");
			  return { id: pick.id };
			})()`);
			t.check(!model.error, model.error);
			t.log("model:", model.id);
			await obs.eval(`app.commands.executeCommandById("onyx-agent:open-onyx")`);
			for (let i = 0; !(await dom(`!!root?.querySelector(".onyx-chat-input")`).catch(() => false)); i++) {
				t.check(i < 40, "the chat view did not open");
				await sleep(250);
			}
			// A white picture with big black text, pasted like a screenshot, then sent with the send button.
			await dom(`(async () => {
			  const c = document.createElement("canvas"); c.width = 600; c.height = 240;
			  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, 600, 240);
			  x.fillStyle = "#000"; x.font = "bold 90px sans-serif"; x.textBaseline = "middle"; x.fillText("ONYX 42", 40, 120);
			  const file = new File([await new Promise((r) => c.toBlob(r, "image/png"))], "image.png", { type: "image/png" });
			  const dt = new DataTransfer(); dt.items.add(file);
			  const input = root.querySelector(".onyx-chat-input");
			  input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
			  for (let i = 0; i < 40 && !root.querySelector(".onyx-chat-tray .onyx-chat-thumb"); i++) await new Promise((r) => setTimeout(r, 100));
			  input.value = "What text is written in this picture? Answer with just the text."; input.dispatchEvent(new Event("input"));
			  root.querySelector(".onyx-chat-send").click();
			  return true;
			})()`);
			let answer = "";
			for (let i = 0; i < 180 && !answer; i++) {
				await sleep(1000);
				answer = await dom(`root.querySelector(".onyx-chat-answer")?.textContent ?? ""`);
				const notice = await dom(`root.querySelector(".onyx-chat-notice").style.display === "none" ? "" : root.querySelector(".onyx-chat-notice-text").textContent`);
				t.check(!notice, `the chat showed a problem: ${notice}`);
			}
			t.log("answer:", JSON.stringify(answer));
			t.check(/ONYX/i.test(answer) && /42/.test(answer), `the model did not read the picture: ${JSON.stringify(answer)}`);
			await sleep(500);
			await obs.screenshot("08-live-image");
		});
	} finally {
		await obs.eval(`(() => { app.saveLocalStorage("onyx-credentials", null); return true; })()`);
	}
}
