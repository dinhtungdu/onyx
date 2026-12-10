// Where Onyx keeps what must not sync with the vault: credentials and chat databases. Tests set ONYX_HOME.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export function onyxHome(): string {
	return process.env.ONYX_HOME || join(homedir(), ".onyx");
}

/** One folder per vault, named by the hash of its base path, so two vaults never share a database. */
export function vaultHome(vaultBasePath: string, home = onyxHome()): string {
	return join(home, "vaults", createHash("sha256").update(vaultBasePath).digest("hex"));
}

export function alfredDatabasePath(vaultBasePath: string, home = onyxHome()): string {
	return join(vaultHome(vaultBasePath, home), "alfred.sqlite");
}
