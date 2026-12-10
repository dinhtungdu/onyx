// Some sign-in flows (ChatGPT, Codex) send a stable ID for this installation. It is made on first use and kept in
// `<ONYX_HOME>/device-id`, so it is per computer: a vault synced to another computer does not share it.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { onyxHome } from "../engine/home.ts";

export function deviceId(file = join(onyxHome(), "device-id")): string {
	try {
		const saved = readFileSync(file, "utf8").trim();
		if (saved) return saved;
	} catch {}
	const id = randomUUID();
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, id, { mode: 0o600 });
	return id;
}
