// Splits a streaming answer into the blocks that are finished and the one still growing.

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Where the finished blocks of a streaming answer end: the start of the last block that has begun after a blank line
 * outside a code fence. Everything before it will not change as more text arrives. Two kinds of line do not start a block,
 * because they continue the one before: an indented line, and a list item that follows a list.
 * A line counts only once it is complete, so a half-typed "2" cannot be taken for a paragraph before it becomes "2. item".
 */
export function stableEnd(text: string): number {
	let end = 0;
	let pos = 0;
	let started = false;
	let blank = false;
	let inList = false;
	let fence: string | undefined;
	for (let nl = text.indexOf("\n"); nl >= 0; pos = nl + 1, nl = text.indexOf("\n", pos)) {
		const line = text.slice(pos, nl);
		if (fence) {
			const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
			if (close && close[0] === fence[0] && close.length >= fence.length) fence = undefined;
			continue;
		}
		if (!line.trim()) {
			blank = true;
			continue;
		}
		if (!started || (blank && !/^[ \t]/.test(line) && !(inList && LIST_ITEM.test(line)))) {
			if (started) end = pos;
			inList = LIST_ITEM.test(line);
		}
		started = true;
		blank = false;
		fence = FENCE.exec(line)?.[1];
	}
	return end;
}
