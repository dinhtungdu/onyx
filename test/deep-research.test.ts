import { describe, expect, it } from "vitest";
import { CAPS, fileName, numberSources, parseJSON, renderNote } from "../src/engine/tools/deep-research.ts";

const branch = (sources: [string, string][], findings: [string, string[]][]) => ({
	query: "q",
	goal: "g",
	sources: sources.map(([url, title]) => ({ url, title })),
	findings: findings.map(([text, urls]) => ({ text, urls })),
	followUps: [],
});

describe("parseJSON", () => {
	it("reads the object inside a code fence and a sentence", () => {
		expect(parseJSON<{ a: number }>('Sure! Here it is:\n```json\n{"a": 1, "b": {"c": [2]}}\n```\nDone.')).toEqual({ a: 1, b: { c: [2] } });
	});
	it("throws when the reply has no object", () => {
		expect(() => parseJSON("no json here")).toThrow("did not answer with JSON");
		expect(() => parseJSON("} then {")).toThrow("did not answer with JSON");
	});
});

describe("fileName", () => {
	it("drops path and link characters, leading dots and extra spaces", () => {
		expect(fileName("../a/b: c?  [d]|e#f^g")).toBe("a b c d e f g");
	});
	it("cuts at 80 characters without leaving a trailing space", () => {
		const title = `${"x".repeat(79)} tail`;
		expect(fileName(title)).toBe("x".repeat(79));
		expect(fileName("y".repeat(100))).toHaveLength(80);
	});
	it("falls back to Research", () => {
		expect(fileName(" / : ")).toBe("Research");
		expect(fileName("...")).toBe("Research");
	});
});

describe("numberSources", () => {
	it("numbers a URL once, in the order it was first read, across branches", () => {
		const a = branch([["https://a", "A"], ["https://b", "B"]], [["one", ["https://b"]]]);
		const b = branch([["https://b", "B again"], ["https://c", "C"]], [["two", ["https://c", "https://b"]]]);
		const { sources, findings } = numberSources([a, b]);
		expect(sources).toEqual([{ url: "https://a", title: "A" }, { url: "https://b", title: "B" }, { url: "https://c", title: "C" }]);
		expect(findings).toEqual(["one [2]", "two [3][2]"]);
	});
	it("drops a citation of a page that is not a source and repeated citations of one page", () => {
		const a = branch([["https://a", "A"]], [["x", ["https://nowhere", "https://a", "https://a"]], ["y", ["https://nowhere"]]]);
		expect(numberSources([a]).findings).toEqual(["x [1]", "y"]);
	});
});

describe("renderNote", () => {
	const sources = [{ url: "https://a", title: "A [draft]" }, { url: "https://b", title: "" }];
	const base = { topic: "How  do\nbees fly?", sources, date: "12 Dec 2026", model: "Sonnet", caps: CAPS };

	it("drops citations of numbers that are not sources, keeps real ones and markdown links", () => {
		const { content, cited } = renderNote({ ...base, report: "## Summary\nBees beat wings [1][5] and glide [2], see [1](https://x.test) and [0], [3]." });
		expect(content).toContain("Bees beat wings \\[1\\] and glide \\[2\\], see [1](https://x.test) and , .");
		expect(cited).toBe(2);
	});

	it("escapes every citation, so Obsidian shows each as plain [n] and not as a link", () => {
		const { content } = renderNote({ ...base, report: "A [1][2][2] and [2][1](https://x.test) and [1][9][2] and \\[1\\]." });
		expect(content).toContain("A \\[1\\]\\[2\\]\\[2\\] and \\[2\\][1](https://x.test) and \\[1\\]\\[2\\] and \\[1\\].");
	});

	it("replaces a Sources section and a title the model added with its own list", () => {
		const report = "# Bee flight\n\n## Summary\nThey flap [1].\n\n## Sources\n\n1. [Made up](https://made.up)\n";
		const { content } = renderNote({ ...base, report });
		expect(content).not.toContain("Bee flight");
		expect(content).not.toContain("made.up");
		expect(content.match(/## Sources/g)).toHaveLength(1);
		expect(content.endsWith("## Sources\n\n1. [A draft](https://a)\n2. [https://b](https://b)\n")).toBe(true);
	});

	it("starts with the about lines and says when a limit stopped the research", () => {
		const { content } = renderNote({ ...base, report: "## Summary\nok [1]", stoppedEarly: "stopped at the page limit" });
		expect(content.startsWith(
			"> Deep research · 12 Dec 2026 · 2 sources · Sonnet  \n" +
			"> Limits: 3 queries per round, 2 rounds, 24 pages, 5 minutes · stopped at the page limit  \n" +
			"> Asked: How do bees fly?\n\n## Summary\nok \\[1\\]\n\n## Sources",
		)).toBe(true);
	});

	it("uses the singular for one source and one round", () => {
		const { content } = renderNote({ ...base, sources: [sources[0]!], caps: { ...CAPS, depth: 1 }, report: "x" });
		expect(content).toContain("1 source ·");
		expect(content).toContain("1 round,");
	});
});
