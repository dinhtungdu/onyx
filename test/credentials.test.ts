import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { FileCredentialStore } from "../src/engine/credentials.ts";

let dir: string;
let store: FileCredentialStore;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "onyx-cred-"));
	store = new FileCredentialStore(join(dir, "home", "credentials.json"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const oauth = (access: string) => ({ type: "oauth" as const, access, refresh: "r", expires: 1 });

test("saves with mode 600 and lists what is stored", async () => {
	await store.modify("openai", async () => ({ type: "api_key", key: "sk-1" }));
	expect((await stat(join(dir, "home", "credentials.json"))).mode & 0o777).toBe(0o600);
	expect(await store.read("openai")).toEqual({ type: "api_key", key: "sk-1" });
	expect(await store.list()).toEqual([{ providerId: "openai", type: "api_key" }]);
});

test("a callback that returns undefined leaves the credential as it was", async () => {
	await store.modify("anthropic", async () => oauth("a1"));
	const result = await store.modify("anthropic", async () => undefined);
	expect(result).toEqual(oauth("a1"));
	expect(await store.read("anthropic")).toEqual(oauth("a1"));
});

test("modify runs one call at a time per provider, and different providers do not block each other", async () => {
	const order: string[] = [];
	const slow = store.modify("anthropic", async (current) => {
		order.push("start-1");
		await new Promise((r) => setTimeout(r, 80));
		order.push("end-1");
		return oauth("first");
	});
	const second = store.modify("anthropic", async (current) => {
		order.push("start-2");
		// The second call must see the first call's result: a refresh that used the old token would lose the rotation.
		expect(current).toEqual(oauth("first"));
		return oauth("second");
	});
	const other = store.modify("openai", async () => {
		order.push("other");
		return { type: "api_key", key: "k" };
	});
	await Promise.all([slow, second, other]);
	expect(order.indexOf("other")).toBeLessThan(order.indexOf("end-1"));
	expect(order.slice(-2)).toEqual(["end-1", "start-2"]);
	expect(await store.read("anthropic")).toEqual(oauth("second"));
	expect(await store.read("openai")).toEqual({ type: "api_key", key: "k" });
});

test("a failing callback keeps the stored credential and does not block the next call", async () => {
	await store.modify("anthropic", async () => oauth("good"));
	await expect(store.modify("anthropic", async () => Promise.reject(new Error("refresh failed")))).rejects.toThrow("refresh failed");
	expect(await store.read("anthropic")).toEqual(oauth("good"));
	await store.modify("anthropic", async () => oauth("again"));
	expect(await store.read("anthropic")).toEqual(oauth("again"));
});

test("delete removes one provider and keeps the rest; the file is valid JSON after many writes", async () => {
	await Promise.all(["a", "b", "c", "d"].map((id) => store.modify(id, async () => ({ type: "api_key", key: id }))));
	await store.delete("b");
	expect((await store.list()).map((c) => c.providerId).sort()).toEqual(["a", "c", "d"]);
	expect(Object.keys(JSON.parse(await readFile(join(dir, "home", "credentials.json"), "utf8"))).sort()).toEqual(["a", "c", "d"]);
});

test("a second store on the same file sees writes at once, so another window's rotated token is not overwritten", async () => {
	const other = new FileCredentialStore(join(dir, "home", "credentials.json"));
	await store.modify("anthropic", async () => oauth("v1"));
	await other.modify("anthropic", async () => oauth("v2"));
	expect(await store.read("anthropic")).toEqual(oauth("v2"));
});
