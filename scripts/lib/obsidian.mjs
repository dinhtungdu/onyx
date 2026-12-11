// Starts a real Obsidian (Electron) headless under Xvfb with a throwaway config and vault copy, and drives
// it over the Chrome DevTools port with `agent-browser`. Every thread's e2e scenarios use this.
//
//   const obs = await startObsidian({ port: 9333 });
//   await obs.eval("app.vault.getName()");           // runs in the renderer, returns the JSON-able result
//   await obs.tab("settings");                      // Settings opens its own window; "vault" goes back to the vault
//   await obs.screenshot("name");                    // PNG in obs.shots
//   await obs.stop();                                // kills only the processes this call started
//
// Mobile mode (`ONYX_E2E_MOBILE=1` or `{ mobile: true }`): runs the same desktop Obsidian with `app.emulateMobile(true)`,
// so `Platform.isMobile` is true and the plugin takes its Android path. Under emulation Obsidian hands plugins a
// `require` that does not load Node packages: it logs `Attempting to load NodeJS package: "<name>"` and returns null.
// The harness records every such log in `window.__nodeLoads` (installed before the plugin loads) and `obs.nodeLoads()`
// reads it, so a scenario run fails when the plugin touched Node or Electron. It also hides the Node globals `process`
// and `Buffer`, which Android's WebView does not have. The page is sized 390x844, a phone screen (ONYX_E2E_VIEWPORT=WxH changes it).
import { execFile, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const repo = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const VAULT_ID = "e2e";

/**
 * @param {object} o
 * @param {number} [o.port]  DevTools port. Env ONYX_E2E_PORT, default 9333. Threads use 9333 to 9336.
 * @param {string} [o.root]  Temp root for config and vault. Env ONYX_E2E_ROOT, default a new temp dir.
 * @param {string} [o.shots] Where screenshots go. Env ONYX_E2E_SHOTS, default `<root>/shots`.
 * @param {string} [o.obsidian] Obsidian binary. Env OBSIDIAN_BIN.
 * @param {boolean} [o.test] Build with test hooks (`plugin.test`). Default true.
 * @param {boolean} [o.mobile] Mobile mode, see above. Env ONYX_E2E_MOBILE=1.
 */
export async function startObsidian(o = {}) {
	const port = Number(o.port ?? process.env.ONYX_E2E_PORT ?? 9333);
	const root = resolve(o.root ?? process.env.ONYX_E2E_ROOT ?? mkdtempSync(join(tmpdir(), `onyx-e2e-${port}-`)));
	const shots = resolve(o.shots ?? process.env.ONYX_E2E_SHOTS ?? join(root, "shots"));
	const bin = o.obsidian ?? process.env.OBSIDIAN_BIN ?? join(homedir(), ".local/opt/obsidian-1.15.1-arm64/obsidian");
	const config = join(root, "config");
	const vault = join(root, "vault");
	const plugin = join(vault, ".obsidian/plugins/onyx-agent");
	const mobile = o.mobile ?? process.env.ONYX_E2E_MOBILE === "1";
	const session = `onyx-${port}`;
	mkdirSync(join(config, "obsidian"), { recursive: true });
	mkdirSync(shots, { recursive: true });
	cpSync(join(repo, "fixtures/vault"), vault, { recursive: true });

	// The plugin is built into the vault only after Obsidian is up. A vault that has plugins when it opens shows a "Do you
	// trust this vault?" dialog, and every way out of it reloads the window.
	writeFileSync(join(config, "obsidian/obsidian.json"), JSON.stringify({ vaults: { [VAULT_ID]: { path: vault, ts: 1700000000000, open: true } } }));

	const log = [];
	const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 1280x800x24", bin, "--no-sandbox", `--remote-debugging-port=${port}`], {
		env: { ...process.env, XDG_CONFIG_HOME: config },
		detached: true, // its own process group, so stop() can end exactly what it started
		stdio: ["ignore", "pipe", "pipe"],
	});
	child.stdout.on("data", (d) => log.push(String(d)));
	child.stderr.on("data", (d) => log.push(String(d)));

	let stopped = false;
	let throttleSocket;
	async function stop() {
		if (stopped) return;
		stopped = true;
		try {
			throttleSocket?.close();
		} catch {}
		await run("agent-browser", ["--session", session, "close"]).catch(() => {});
		for (const signal of ["SIGTERM", "SIGKILL"]) {
			try {
				process.kill(-child.pid, signal);
			} catch {
				return;
			}
			await sleep(2000);
		}
	}

	const cli = (args) => run("agent-browser", ["--session", session, "--cdp", String(port), ...args], { maxBuffer: 64 << 20, timeout: 180_000 });
	/** Runs an expression or async IIFE in Obsidian's renderer. The result must be JSON-able. */
	async function evaluate(js) {
		const { stdout } = await cli(["eval", `(async () => JSON.stringify(await (${js})))()`]);
		const outer = JSON.parse(stdout.trim());
		return outer === undefined || outer === null ? undefined : JSON.parse(outer);
	}
	/**
	 * Obsidian opens Settings in a second window, which agent-browser then follows. agent-browser never reuses a tab id,
	 * so the second Settings window of a run is not `t2`. Names are therefore resolved to the live window:
	 * `tab("t1")` or `tab("vault")` is the vault window; `tab("t2")` or `tab("settings")` is the open Settings window
	 * (it waits a few seconds for it to appear). Any other id is passed through to agent-browser.
	 */
	async function tab(id) {
		if (mobile && ["t1", "vault", "t2", "settings"].includes(id)) return; // Settings opens in the same window on mobile
		if (id === "t1" || id === "vault") return cli(["tab", "t1"]);
		if (id !== "t2" && id !== "settings") return cli(["tab", id]);
		for (let i = 0; ; i++) {
			const { stdout } = await cli(["tab", "list", "--json"]);
			const settings = JSON.parse(stdout).data.tabs.filter((t) => /^Settings\b/.test(t.title ?? ""));
			if (settings.length) return cli(["tab", settings.at(-1).tabId]);
			if (i >= 20) throw new Error("No Settings window is open");
			await sleep(250);
		}
	}
	async function screenshot(name) {
		const file = join(shots, `${name}.png`);
		await cli(["screenshot", file]);
		return file;
	}

	try {
		for (let i = 0; ; i++) {
			if (i > 60) throw new Error(`Obsidian did not open DevTools on port ${port}:\n${log.join("")}`);
			if ((await fetch(`http://127.0.0.1:${port}/json/version`).catch(() => undefined))?.ok) break;
			await sleep(500);
		}
		for (let i = 0; ; i++) {
			if (i > 60) throw new Error("Obsidian did not finish loading the vault");
			if (await evaluate("typeof app !== 'undefined' && !!app.workspace && app.workspace.layoutReady").catch(() => false)) break;
			await sleep(500);
		}
		if (mobile) {
			// emulateMobile reloads the window, and the flag survives the reload.
			await evaluate("app.emulateMobile(true)").catch(() => {});
			for (let i = 0; ; i++) {
				if (i > 60) throw new Error("Mobile emulation did not come up");
				if (await evaluate("document.body.classList.contains('emulate-mobile') && app.isMobile && app.workspace.layoutReady").catch(() => false)) break;
				await sleep(500);
			}
			// A phone's screen. The window is 1280x800, so set the page size the way a phone has it. Env ONYX_E2E_VIEWPORT=WxH overrides it.
			const [width, height] = (process.env.ONYX_E2E_VIEWPORT ?? "390x844").split("x");
			await cli(["set", "viewport", width, height]);
			await evaluate(`(() => {
				window.__nodeLoads = [];
				const original = console.error.bind(console);
				console.error = (...args) => {
					const found = /Attempting to load NodeJS package: "([^"]+)"/.exec(String(args[0]?.message ?? args[0]));
					if (found) window.__nodeLoads.push(found[1]);
					return original(...args);
				};
				// Android's WebView has no Node globals. With them gone, code that checks \`typeof process\` takes its browser path, as it would there.
				for (const name of ["process", "Buffer"]) Object.defineProperty(window, name, { value: undefined, writable: true, configurable: true });
				return true;
			})()`);
		}
		await run("node", [join(repo, "esbuild.config.mjs"), ...(o.test === false ? [] : ["--test"]), "--outdir", plugin], { cwd: repo });
		await evaluate("app.plugins.loadManifests().then(() => true)");
		// Restricted mode is `localStorage["enable-plugin-<vault id>"]`; setEnable(true) turns it off. No click needed.
		await evaluate("app.plugins.setEnable(true).then(() => true)");
		await evaluate('app.plugins.enablePlugin("onyx-agent").then(() => true)');
		for (let i = 0; !(await evaluate("!!app.plugins.getPlugin('onyx-agent')?.chat")); i++) {
			if (i > 60) throw new Error(`The Onyx plugin did not load. Node packages it asked for: ${JSON.stringify(mobile ? await evaluate("window.__nodeLoads").catch(() => "?") : "n/a")}\n${log.join("")}`);
			await sleep(500);
		}
		const early = mobile ? await evaluate("window.__nodeLoads") : [];
		if (early.length) throw new Error(`Loading the Onyx plugin asked for Node packages: ${early.join(", ")}`);
	} catch (error) {
		await stop();
		throw error;
	}
	/**
	 * Sends one Chrome DevTools command to the vault window and returns its result. Chrome drops settings such as CPU
	 * throttling when the connection that set them closes, so the connection stays open until `stop()`.
	 */
	let nextId = 0;
	async function cdp(method, params = {}) {
		if (!throttleSocket) {
			const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
			const page = targets.find((t) => t.type === "page" && !/^Settings\b/.test(t.title ?? ""));
			throttleSocket = new WebSocket(page.webSocketDebuggerUrl);
			await new Promise((resolve, reject) => {
				throttleSocket.onopen = resolve;
				throttleSocket.onerror = () => reject(new Error("could not open the DevTools socket"));
			});
		}
		const id = ++nextId;
		return new Promise((resolve, reject) => {
			const listen = (event) => {
				const message = JSON.parse(event.data);
				if (message.id !== id) return;
				throttleSocket.removeEventListener("message", listen);
				message.error ? reject(new Error(message.error.message)) : resolve(message.result);
			};
			throttleSocket.addEventListener("message", listen);
			throttleSocket.send(JSON.stringify({ id, method, params }));
		});
	}
	/** Slows the vault window's CPU by `rate` (1 is normal; 4 stands in for a mid-range phone). */
	const throttle = (rate) => cdp("Emulation.setCPUThrottlingRate", { rate });
	/** Mobile mode: the Node or Electron packages the plugin asked for so far. Always empty on desktop. */
	const nodeLoads = async () => (mobile ? await evaluate("window.__nodeLoads") : []);
	return { port, root, vault, shots, plugin, mobile, eval: evaluate, tab, screenshot, cdp, throttle, stop, nodeLoads, log: () => log.join("") };
}

export { repo };
