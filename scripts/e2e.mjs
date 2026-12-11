// `npm run e2e [-- e2e/engine.mjs ...]`: builds Onyx, starts a headless Obsidian on a throwaway vault, and runs the
// scenario files in e2e/ (or the ones named) against it. Env: ONYX_E2E_PORT (9333), ONYX_E2E_ROOT, ONYX_E2E_SHOTS,
// ONYX_E2E_KEEP=1 to keep the temp dir, ONYX_E2E_LIVE=0 to skip scenarios that call a real provider, ONYX_E2E_MOBILE=1 for
// mobile mode (emulated mobile, Android code path, any Node or Electron load by the plugin fails the scenario).
// A scenario file default-exports `async (obs, t) => {}`; `t.step(name, fn)` records a result and `t.check(cond, msg)` fails.
import { readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { repo, startObsidian } from "./lib/obsidian.mjs";

const named = process.argv.slice(2);
const files = (named.length ? named : readdirSync(join(repo, "e2e")).filter((f) => f.endsWith(".mjs")).sort().map((f) => join("e2e", f))).map((f) => resolve(repo, f));

let failures = 0;
const t = {
	async step(name, fn) {
		try {
			await fn();
			console.log(`  ok   ${name}`);
		} catch (error) {
			failures++;
			console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.message : error}`);
		}
	},
	check(condition, message) {
		if (!condition) throw new Error(message);
	},
	log: (...args) => console.log("       ", ...args),
};

const obs = await startObsidian();
console.log(`Obsidian is up on port ${obs.port}${obs.mobile ? " (mobile mode)" : ""}; root ${obs.root}`);
const builtinProviders = await obs.eval("app.plugins.getPlugin('onyx-agent').models.getProviders().map((p) => p.id)");

/**
 * Scenarios share one Obsidian, so each starts from the same state: the vault window, Settings closed, only the built-in
 * providers, no saved credentials or default model, and an empty chat. (A scenario that registers a faux provider or
 * saves a key would otherwise change what the next one sees.)
 */
async function reset() {
	await obs.tab("vault");
	await obs.eval(`(async () => {
		const p = app.plugins.getPlugin('onyx-agent'), builtin = new Set(${JSON.stringify(builtinProviders)});
		app.setting.close();
		for (const provider of p.models.getProviders()) if (!builtin.has(provider.id)) p.models.deleteProvider(provider.id);
		for (const { providerId } of await p.credentials.list()) await p.credentials.delete(providerId);
		p.settings.defaultModel = undefined;
		p.settings.defaultEffort = undefined;
		await p.saveSettings();
		await p.chat.deleteHistory();
		return true;
	})()`);
}

try {
	for (const file of files) {
		console.log(`\n${file.replace(`${repo}/`, "")}`);
		try {
			await reset();
			await (await import(pathToFileURL(file).href)).default(obs, t);
			// Mobile mode: the plugin must not have asked for a Node or Electron package. A scenario that does so on purpose clears the list.
			const loads = await obs.nodeLoads();
			if (loads.length) throw new Error(`the plugin tried to load Node packages: ${loads.join(", ")}`);
		} catch (error) {
			failures++;
			console.log(`  FAIL ${file.replace(`${repo}/`, "")} stopped early\n       ${error instanceof Error ? error.message : error}`);
		}
	}
} finally {
	await obs.stop();
	if (!process.env.ONYX_E2E_KEEP) rmSync(obs.root, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
