// What a user message is made of, and how to read it back. A message is plain pi-ai content blocks:
//   the typed text, then `[Open note: path]` (a path only; the model reads the note with its tools),
//   then each attachment as a label block (plus an image block, or the file text in the same block).
// The labels follow Markup's. The transcript finds them again to draw thumbnails and chips instead of raw text.
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

export type UserContent = (TextContent | ImageContent)[];

export const MAX_ATTACHMENTS = 8;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_TEXT_BYTES = 200_000;

export interface Attachment {
	id: string;
	/** What the chip shows: the file name, with " (text only)" for a PDF. */
	name: string;
	kind: "image" | "file";
	content: UserContent;
}

const NOTE = /^\[Open note: (.+)\]$/;
const IMAGE = /^\[Attached image: (.+)\]$/;
const FILE = /^\[(?:Attached text file|Extracted PDF text): ([^\n]+)\]\n/;

export const imageLabel = (name: string) => `[Attached image: ${name}]`;
export const fileLabel = (name: string, text: string) => `[Attached text file: ${name}]\n${text}`;
export const pdfLabel = (name: string, text: string) => `[Extracted PDF text: ${name}]\n${text}`;

/** The content to send. A plain message with no note and no attachment stays a string. */
export function userContent(text: string, note: string | undefined, attachments: readonly Attachment[]): string | UserContent {
	if (!note && !attachments.length) return text;
	return [
		...(text ? [{ type: "text" as const, text }] : []),
		...(note ? [{ type: "text" as const, text: `[Open note: ${note}]` }] : []),
		...attachments.flatMap((a) => a.content),
	];
}

export interface ShownAttachment {
	name: string;
	kind: "image" | "file";
	/** The image to draw, for an image. */
	image?: { data: string; mimeType: string };
}

export interface ShownMessage {
	text: string;
	note?: string;
	attachments: ShownAttachment[];
}

/** Splits a stored user message into the typed text, the open note and the attachments. */
export function parseUser(content: string | readonly { type: string }[] | undefined): ShownMessage {
	if (typeof content === "string") return { text: content, attachments: [] };
	const shown: ShownMessage = { text: "", attachments: [] };
	const texts: string[] = [];
	let imageName: string | undefined;
	for (const block of content ?? []) {
		if (block.type === "image") {
			const { data, mimeType } = block as ImageContent;
			shown.attachments.push({ name: imageName ?? "Image", kind: "image", image: { data, mimeType } });
			imageName = undefined;
		} else if (block.type === "text") {
			const text = (block as TextContent).text;
			const note = NOTE.exec(text);
			const image = IMAGE.exec(text);
			const file = FILE.exec(text);
			if (note) shown.note = note[1]!;
			else if (image) imageName = image[1]!;
			else if (file) shown.attachments.push({ name: text.startsWith("[Extracted") ? `${file[1]} (text only)` : file[1]!, kind: "file" });
			else texts.push(text);
		}
	}
	shown.text = texts.join("\n");
	return shown;
}
