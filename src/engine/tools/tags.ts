// Tag rules for find_by_tag. Pure, so they run in plain unit tests. Obsidian ignores case in tags, and a nested tag
// belongs to its parents: #project/onyx matches a search for #project.

/** A tag without its leading "#", in lower case. */
export function normalizeTag(tag: string): string {
	return tag.trim().replace(/^#+/, "").toLowerCase();
}

/** True when `tag` is `wanted` or a tag nested under it. `project` does not match `projects`. */
export function tagMatches(tag: string, wanted: string): boolean {
	const have = normalizeTag(tag);
	const want = normalizeTag(wanted);
	return have === want || have.startsWith(`${want}/`);
}
