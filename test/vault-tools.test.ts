// The two pure rules the vault tools rely on: which paths are allowed, and how `edit` matches text.
import { expect, test } from "vitest";
import { applyEdits } from "../src/engine/tools/edits.ts";
import { resolveVaultFile, resolveVaultPath } from "../src/engine/tools/paths.ts";

const paths = { base: "/home/me/vault", configDir: ".obsidian" };
const rel = (input: string) => resolveVaultPath(input, paths);

test("paths: relative, leading slash and the vault's own absolute path all mean the same note", () => {
	expect(rel("Daily/12-02.md")).toBe("Daily/12-02.md");
	expect(rel("/Daily/12-02.md")).toBe("Daily/12-02.md");
	expect(rel("./Daily//12-02.md")).toBe("Daily/12-02.md");
	expect(rel("/home/me/vault/Daily/12-02.md")).toBe("Daily/12-02.md");
	expect(rel("/")).toBe("");
	expect(rel("")).toBe("");
});

test("paths: .. is refused anywhere, even when it would stay inside", () => {
	for (const bad of ["../x.md", "a/../../x.md", "a/../b.md", "..", "/..", "a\\..\\..\\x.md", "/home/me/vault/../secret.md"]) {
		expect(() => rel(bad), bad).toThrow(/inside the vault/);
	}
});

test("paths: a sibling folder that only starts like the vault is not the vault", () => {
	expect(rel("/home/me/vault2/x.md")).toBe("home/me/vault2/x.md");
});

test("paths: Windows drive paths are refused", () => {
	expect(() => rel("C:\\Users\\me\\x.md")).toThrow(/inside the vault/);
});

test("paths: the config folder is off limits, in any case, but a look-alike folder is fine", () => {
	for (const bad of [".obsidian", ".obsidian/plugins/x/data.json", "/.OBSIDIAN/app.json", "a/../.obsidian/x"]) {
		expect(() => rel(bad), bad).toThrow();
	}
	expect(rel(".obsidian-notes/a.md")).toBe(".obsidian-notes/a.md");
	expect(rel("Notes/.obsidian/a.md")).toBe("Notes/.obsidian/a.md");
	expect(() => resolveVaultPath("cfg/sub/x.json", { base: "/v", configDir: "cfg/sub" })).toThrow();
	expect(() => resolveVaultFile("/", paths)).toThrow(/file path is required/);
});

const text = "# Plan\n\n- buy milk\n- call Sam\n- buy milk\n";

test("edit: replaces exact unique matches, in any order, against the original text", () => {
	const out = applyEdits(text, [{ oldText: "call Sam", newText: "call Alex" }, { oldText: "# Plan", newText: "# Today" }], "n.md");
	expect(out).toBe("# Today\n\n- buy milk\n- call Alex\n- buy milk\n");
});

test("edit: an oldText that appears twice is refused, and so is one that is missing", () => {
	expect(() => applyEdits(text, [{ oldText: "buy milk", newText: "x" }], "n.md")).toThrow(/more than once/);
	expect(() => applyEdits(text, [{ oldText: "buy eggs", newText: "x" }], "n.md")).toThrow(/Could not find/);
	expect(() => applyEdits("aaa", [{ oldText: "aa", newText: "b" }], "n.md")).toThrow(/more than once/);
});

test("edit: all or none, and every edit matches the original, not the result of an earlier edit", () => {
	expect(() => applyEdits(text, [{ oldText: "# Plan", newText: "# Today" }, { oldText: "nope", newText: "x" }], "n.md")).toThrow(/edits\[1\]/);
	expect(() => applyEdits(text, [{ oldText: "# Plan", newText: "# Today" }, { oldText: "# Today", newText: "# Later" }], "n.md")).toThrow(/Could not find/);
});

test("edit: overlapping edits, empty oldText and no-op edits are refused", () => {
	expect(() => applyEdits(text, [{ oldText: "call Sam\n- buy", newText: "x" }, { oldText: "Sam\n", newText: "y" }], "n.md")).toThrow(/overlap/);
	expect(() => applyEdits(text, [{ oldText: "", newText: "x" }], "n.md")).toThrow(/must not be empty/);
	expect(() => applyEdits(text, [{ oldText: "# Plan", newText: "# Plan" }], "n.md")).toThrow(/No changes/);
	expect(() => applyEdits(text, [], "n.md")).toThrow(/at least one/);
});

test("edit: a CRLF file matches LF oldText and stays CRLF", () => {
	const crlf = "one\r\ntwo\r\nthree\r\n";
	expect(applyEdits(crlf, [{ oldText: "one\ntwo", newText: "uno\ndos" }], "n.md")).toBe("uno\r\ndos\r\nthree\r\n");
});
