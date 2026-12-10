// `npm run e2e [-- e2e/engine.mjs ...]`: builds Onyx, starts a headless Obsidian on a throwaway vault, and runs the
// scenario files in e2e/ (or the ones named) against it. Env: ONYX_E2E_PORT (9333), ONYX_E2E_ROOT, ONYX_E2E_SHOTS,
// ONYX_E2E_KEEP=1 to keep the temp dir, ONYX_E2E_LIVE=0 to skip scenarios that call a real provider.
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
console.log(`Obsidian is up on port ${obs.port}; root ${obs.root}`);
try {
	for (const file of files) {
		console.log(`\n${file.replace(`${repo}/`, "")}`);
		await (await import(pathToFileURL(file).href)).default(obs, t);
	}
} finally {
	await obs.stop();
	if (!process.env.ONYX_E2E_KEEP) rmSync(obs.root, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
