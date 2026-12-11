import type { AuthInteraction, CredentialStore, Models } from "@earendil-works/pi-ai";
import { expect, test, vi } from "vitest";
import { LoginSession } from "../src/providers/login-session.ts";
import { BUSY_MESSAGE, ProviderManager } from "../src/providers/manager.ts";

const session = (openExternal = vi.fn(async () => {})) => ({ openExternal, s: new LoginSession({ openExternal, onChange: () => {} }) });
const fakeModels = (login: (id: string, type: string, interaction: AuthInteraction) => Promise<unknown>) =>
	({ login, logout: async () => {} }) as unknown as Models;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("each question is answered once, and an old answer cannot take the next question", async () => {
	const answers: string[] = [];
	const { s } = session();
	const done = s.run(
		fakeModels(async (_id, _type, i) => {
			answers.push(await i.prompt({ type: "select", message: "How?", options: [{ id: "browser", label: "Browser" }] }));
			answers.push(await i.prompt({ type: "text", message: "Domain?" }));
		}),
		"p",
		"oauth",
	);
	await tick();
	const first = s.question!;
	s.respond(first.id, "browser");
	s.respond(first.id, "again"); // a second answer to the same question is dropped
	await tick();
	expect(s.question?.prompt.message).toBe("Domain?");
	s.respond(first.id, "stale"); // the old id must not answer the new question
	expect(s.question?.prompt.message).toBe("Domain?");
	s.respond(s.question!.id, "ghe.example.com");
	expect(await done).toBe(true);
	expect(answers).toEqual(["browser", "ghe.example.com"]);
});

test("a prompt the flow cancels itself is dropped, and cancel aborts the flow without an error", async () => {
	const { s } = session();
	const flowSignal: AbortSignal[] = [];
	const done = s.run(
		fakeModels(async (_id, _type, i) => {
			flowSignal.push(i.signal!);
			const manual = new AbortController();
			const pending = i.prompt({ type: "manual_code", message: "Paste", signal: manual.signal });
			void pending.catch(() => {});
			await tick();
			expect(s.question?.prompt.message).toBe("Paste");
			manual.abort(); // the loopback callback won
			await tick();
			expect(s.question).toBeUndefined();
			await i.prompt({ type: "text", message: "Next" });
		}),
		"p",
		"oauth",
	);
	await tick();
	await tick();
	expect(s.question?.prompt.message).toBe("Next");
	s.cancel();
	expect(await done).toBe(false);
	expect(flowSignal[0]!.aborted).toBe(true);
	expect(s.error).toBeUndefined();
	expect(s.running).toBe(false);
});

test("an auth URL opens in the system browser, and a non-web URL does not", async () => {
	const { s, openExternal } = session();
	await s.run(
		fakeModels(async (_id, _type, i) => {
			i.notify({ type: "auth_url", url: "https://example.com/login" });
			i.notify({ type: "auth_url", url: "file:///etc/passwd" });
			await tick();
		}),
		"p",
		"oauth",
	);
	expect(openExternal).toHaveBeenCalledTimes(1);
	expect(openExternal).toHaveBeenCalledWith("https://example.com/login");
	expect(s.events.map((e) => e.type)).toEqual(["auth_url", "auth_url"]);
});

test("the API key answers the first secret prompt only", async () => {
	const { s } = session();
	const seen: string[] = [];
	const done = s.run(
		fakeModels(async (_id, _type, i) => {
			seen.push(await i.prompt({ type: "secret", message: "Key" }));
			seen.push(await i.prompt({ type: "text", message: "Account ID" }));
		}),
		"cloudflare",
		"api_key",
		"sk-1",
	);
	await tick();
	expect(s.question?.prompt.message).toBe("Account ID");
	s.respond(s.question!.id, "acct");
	await done;
	expect(seen).toEqual(["sk-1", "acct"]);
});

const stubManager = (check: () => Promise<unknown>, stored: { providerId: string; type: "api_key" | "oauth" }[]) => {
	const models = {
		getProviders: () => [{ id: "a", name: "A" }],
		checkAuth: check,
		logout: vi.fn(async () => {}),
		login: vi.fn(async () => {}),
	} as unknown as Models;
	const credentials = { list: async () => stored } as unknown as CredentialStore;
	return { models, manager: new ProviderManager(models, credentials, { changed: vi.fn(), busy: () => {} }) };
};

test("a failed access check keeps the saved credential and reports the error", async () => {
	const { manager } = stubManager(async () => undefined, [{ providerId: "a", type: "oauth" }]);
	expect(await manager.refresh()).toBeUndefined();
	expect(manager.statuses.get("a")).toMatchObject({ connected: true, stored: "oauth" });
	const failing = stubManager(async () => Promise.reject(new Error("offline")), [{ providerId: "a", type: "oauth" }]);
	const error = await failing.manager.refresh();
	expect(error).toContain("offline");
	expect(failing.manager.statuses.get("a")).toMatchObject({ connected: true, stored: "oauth" });
});

test("only one credential operation runs at a time", async () => {
	const { manager, models } = stubManager(async () => undefined, []);
	let release!: () => void;
	(models.logout as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
	const first = manager.disconnect("a");
	expect(await manager.disconnect("a")).toBe(BUSY_MESSAGE);
	expect(await manager.signIn(new LoginSession({ openExternal: async () => {}, onChange: () => {} }), "a", "oauth")).toBe(BUSY_MESSAGE);
	release();
	expect(await first).toBeUndefined();
	expect(await manager.disconnect("a")).toBeUndefined();
});

test("a prompt the platform answers is never shown, and other prompts still are", async () => {
	const answers: string[] = [];
	const s = new LoginSession({ openExternal: async () => {}, onChange: () => {}, autoAnswer: (_id, prompt) => (prompt.type === "select" ? "copy_code" : undefined) });
	const done = s.run(
		fakeModels(async (_id, _type, i) => {
			answers.push(await i.prompt({ type: "select", message: "How?", options: [{ id: "browser", label: "Browser" }, { id: "copy_code", label: "Copy" }] }));
			answers.push(await i.prompt({ type: "manual_code", message: "Paste it" }));
		}),
		"p",
		"oauth",
	);
	await tick();
	expect(s.question?.prompt.message).toBe("Paste it"); // the select was skipped
	s.respond(s.question!.id, "code#state");
	expect(await done).toBe(true);
	expect(answers).toEqual(["copy_code", "code#state"]);
});
