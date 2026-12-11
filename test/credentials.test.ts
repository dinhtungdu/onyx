import { expect, test } from "vitest";
import { LocalCredentialStore } from "../src/engine/credentials.ts";
import type { Credential } from "@earendil-works/pi-ai";

/** Obsidian's `loadLocalStorage` and `saveLocalStorage`: JSON in, JSON out, and a falsy value removes the key. */
function fakeApp(storage = new Map<string, string>()) {
	return {
		storage,
		loadLocalStorage: (key: string) => (storage.has(key) ? JSON.parse(storage.get(key)!) : null),
		saveLocalStorage: (key: string, data: unknown) => (data ? storage.set(key, JSON.stringify(data)) : storage.delete(key)),
	};
}

const oauth = (access: string) => ({ type: "oauth" as const, access, refresh: "r", expires: 1 });
const setup = () => {
	const app = fakeApp();
	return { app, store: new LocalCredentialStore(app) };
};

test("saves to the vault's local storage and lists what is stored", async () => {
	const { app, store } = setup();
	await store.modify("openai", async () => ({ type: "api_key", key: "sk-1" }));
	expect(await store.read("openai")).toEqual({ type: "api_key", key: "sk-1" });
	expect(await store.list()).toEqual([{ providerId: "openai", type: "api_key" }]);
	expect([...app.storage.keys()]).toEqual(["onyx-credentials"]);
});

test("a callback that returns undefined leaves the credential as it was", async () => {
	const { store } = setup();
	await store.modify("anthropic", async () => oauth("a1"));
	const result = await store.modify("anthropic", async () => undefined);
	expect(result).toEqual(oauth("a1"));
	expect(await store.read("anthropic")).toEqual(oauth("a1"));
});

test("modify runs one call at a time per provider, and different providers do not block each other", async () => {
	const { store } = setup();
	const order: string[] = [];
	const slow = store.modify("anthropic", async () => {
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
	const { store } = setup();
	await store.modify("anthropic", async () => oauth("good"));
	await expect(store.modify("anthropic", async () => Promise.reject(new Error("refresh failed")))).rejects.toThrow("refresh failed");
	expect(await store.read("anthropic")).toEqual(oauth("good"));
	await store.modify("anthropic", async () => oauth("again"));
	expect(await store.read("anthropic")).toEqual(oauth("again"));
});

test("delete removes one provider and keeps the rest; deleting the last one clears the key", async () => {
	const { app, store } = setup();
	await Promise.all(["a", "b", "c"].map((id) => store.modify(id, async () => ({ type: "api_key", key: id }) as Credential)));
	await store.delete("b");
	expect((await store.list()).map((c) => c.providerId).sort()).toEqual(["a", "c"]);
	await store.delete("a");
	await store.delete("c");
	expect(app.storage.size).toBe(0);
});

test("a second store on the same storage sees writes at once, so a rotated token is not overwritten", async () => {
	const { app, store } = setup();
	const other = new LocalCredentialStore(app);
	await store.modify("anthropic", async () => oauth("v1"));
	await other.modify("anthropic", async () => oauth("v2"));
	expect(await store.read("anthropic")).toEqual(oauth("v2"));
});
