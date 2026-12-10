// Exact-text edits, as pi-durable's `edit` tool does them: every `oldText` is matched against the original text,
// each must match exactly once, and no two may overlap. Any failure throws and the caller writes nothing.

export interface TextEdit {
	oldText: string;
	newText: string;
}

/** Returns the edited text. A file with CRLF line endings matches LF text and keeps its CRLF endings. */
export function applyEdits(text: string, edits: readonly TextEdit[], path: string): string {
	if (edits.length === 0) throw new Error("edits must contain at least one replacement.");
	const crlf = text.includes("\r\n");
	const original = crlf ? text.replace(/\r\n/g, "\n") : text;
	const found = edits.map((edit, i) => {
		const label = edits.length === 1 ? "the text" : `edits[${i}]`;
		const oldText = crlf ? edit.oldText.replace(/\r\n/g, "\n") : edit.oldText;
		if (oldText === "") throw new Error(`${label}: oldText must not be empty in ${path}.`);
		const start = original.indexOf(oldText);
		if (start === -1) throw new Error(`Could not find ${label} in ${path}. The oldText must match exactly, including whitespace and newlines.`);
		if (original.indexOf(oldText, start + 1) !== -1) throw new Error(`${label} appears more than once in ${path}. Add surrounding text to make oldText unique.`);
		return { start, end: start + oldText.length, newText: crlf ? edit.newText.replace(/\r?\n/g, "\n") : edit.newText, i };
	});
	found.sort((a, b) => a.start - b.start);
	for (let k = 1; k < found.length; k++) {
		if (found[k]!.start < found[k - 1]!.end) throw new Error(`edits[${found[k - 1]!.i}] and edits[${found[k]!.i}] overlap in ${path}. Merge them into one edit.`);
	}
	let out = "";
	let at = 0;
	for (const f of found) {
		out += original.slice(at, f.start) + f.newText;
		at = f.end;
	}
	out += original.slice(at);
	if (out === original) throw new Error(`No changes made to ${path}: the replacements match the existing text.`);
	return crlf ? out.replace(/\n/g, "\r\n") : out;
}
