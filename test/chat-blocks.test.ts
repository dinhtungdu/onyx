import { describe, expect, it } from "vitest";
import { stableEnd } from "../src/chat/blocks.ts";

/** The text before the boundary and after it. */
const split = (text: string) => {
	const end = stableEnd(text);
	return [text.slice(0, end), text.slice(end)];
};

describe("stableEnd", () => {
	it("keeps a single block, finished or not, as the tail", () => {
		expect(split("One paragraph\nstill the same one")).toEqual(["", "One paragraph\nstill the same one"]);
		expect(split("One paragraph\n\n")).toEqual(["", "One paragraph\n\n"]);
	});

	it("finishes a paragraph once the next block has a whole line", () => {
		expect(split("First.\n\nSecond, half")).toEqual(["", "First.\n\nSecond, half"]);
		expect(split("First.\n\nSecond.\nthird")).toEqual(["First.\n\n", "Second.\nthird"]);
	});

	it("never splits inside a code fence, even at a blank line", () => {
		const code = "```js\nconst a = 1;\n\nconst b = 2;\n";
		expect(split(`Intro.\n\n${code}`)).toEqual(["Intro.\n\n", code]);
		expect(split(`Intro.\n\n${code}\`\`\`\n\nAfter.\nmore`)).toEqual([`Intro.\n\n${code}\`\`\`\n\n`, "After.\nmore"]);
		// A longer fence is not closed by a shorter one.
		const long = "````\n\n```\n\nstill code\n";
		expect(split(`Intro.\n\n${long}`)).toEqual(["Intro.\n\n", long]);
	});

	it("keeps a list together, so numbering and loose spacing come out as in the whole render", () => {
		const list = "1. one\n\n2. two\n\n3. three\n";
		expect(split(`Intro.\n\n${list}`)).toEqual(["Intro.\n\n", list]);
		expect(split("- a\n\n  continued\n\n- b\nmore")).toEqual(["", "- a\n\n  continued\n\n- b\nmore"]);
	});

	it("ends a list at the next block that is not a list item", () => {
		expect(split("- a\n- b\n\nAfter the list.\nmore")).toEqual(["- a\n- b\n\n", "After the list.\nmore"]);
	});

	it("only moves forward as text arrives", () => {
		const full = "# Title\n\nIntro.\n\n```\ncode\n\nmore\n```\n\n- a\n- b\n\nEnd.\nlast\n";
		let last = 0;
		for (let i = 1; i <= full.length; i++) {
			const end = stableEnd(full.slice(0, i));
			expect(end).toBeGreaterThanOrEqual(last);
			last = end;
		}
	});
});
