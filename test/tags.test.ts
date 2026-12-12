// Tag matching for find_by_tag.
import { expect, test } from "vitest";
import { normalizeTag, tagMatches } from "../src/engine/tools/tags.ts";

test("a tag matches itself and the tags nested under it, ignoring case and the #", () => {
	expect(tagMatches("#project/onyx", "project")).toBe(true);
	expect(tagMatches("#project/onyx/ui", "#Project")).toBe(true);
	expect(tagMatches("#Project", "#project")).toBe(true);
	expect(tagMatches("#project/onyx", "project/onyx")).toBe(true);
});

test("a tag does not match a longer name, a parent, or a tag that only contains it", () => {
	expect(tagMatches("#projects", "project")).toBe(false);
	expect(tagMatches("#project", "project/onyx")).toBe(false);
	expect(tagMatches("#my/project", "project")).toBe(false);
});

test("normalizeTag strips the # and spaces and lowers the case", () => {
	expect(normalizeTag(" #Ideas ")).toBe("ideas");
});
