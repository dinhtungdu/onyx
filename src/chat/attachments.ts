// Reads a picked or pasted file into an `Attachment`. Browser APIs only, so it runs on Android too.
// Images become JPEG (at most 1600 px, quality 0.85), text files are read as UTF-8, PDFs give their text through Obsidian's pdf.js.
import { loadPdfJs } from "obsidian";
import { fileLabel, imageLabel, MAX_FILE_BYTES, MAX_TEXT_BYTES, pdfLabel, type Attachment } from "./message.ts";

const MAX_IMAGE_SIDE = 1600;
const JPEG_QUALITY = 0.85;

let counter = 0;
const id = () => `attachment-${Date.now()}-${counter++}`;
const isPdf = (file: File) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/** Reads one file. Throws an Error whose message is ready to show the user. */
export async function readAttachment(file: File, name = file.name): Promise<Attachment> {
	if (file.size > MAX_FILE_BYTES) throw new Error(`${name} is too large. Maximum file size is 20 MB.`);
	if (file.type.startsWith("image/")) {
		const jpegName = name.replace(/\.[^./]+$/, "") + ".jpg";
		const data = await toJpeg(file).catch(() => {
			throw new Error(`Could not decode image ${name}.`);
		});
		return { id: id(), name: jpegName, kind: "image", content: [{ type: "text", text: imageLabel(jpegName) }, { type: "image", data, mimeType: "image/jpeg" }] };
	}
	const pdf = isPdf(file);
	const text = pdf ? await pdfText(file, name) : await utf8Text(file, name);
	if (!text.trim()) throw new Error(`${name} is empty.`);
	if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) throw new Error(`${name} contains too much text. Maximum is 200 KB.`);
	return pdf
		? { id: id(), name: `${name} (text only)`, kind: "file", content: [{ type: "text", text: pdfLabel(name, text) }] }
		: { id: id(), name, kind: "file", content: [{ type: "text", text: fileLabel(name, text) }] };
}

/** Draws the image on a canvas, white behind any transparency, and returns it as base64 JPEG. */
async function toJpeg(blob: Blob): Promise<string> {
	const bitmap = await createImageBitmap(blob);
	try {
		const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext("2d")!;
		context.fillStyle = "#fff";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
		if (!jpeg) throw new Error("no JPEG");
		return await base64(jpeg);
	} finally {
		bitmap.close();
	}
}

function base64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error);
		reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
		reader.readAsDataURL(blob);
	});
}

/** Any file that is valid UTF-8 without NUL bytes counts as text: a phone often gives `.md` and code files no type. */
async function utf8Text(file: File, name: string): Promise<string> {
	const bytes = new Uint8Array(await file.arrayBuffer());
	try {
		if (bytes.includes(0)) throw new Error("binary");
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		throw new Error(`${name} is not supported. Attach images, UTF-8 text/code, or PDFs with readable text.`);
	}
}

async function pdfText(file: File, name: string): Promise<string> {
	const noText = new Error(`${name} has no readable text. Attach images of scanned pages instead.`);
	let pdf: any;
	try {
		const pdfjs = await loadPdfJs();
		pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
		let text = "";
		for (let n = 1; n <= pdf.numPages; n++) {
			const content = await (await pdf.getPage(n)).getTextContent();
			text += content.items.map((i: { str?: string; hasEOL?: boolean }) => (i.str ?? "") + (i.hasEOL ? "\n" : "")).join("") + "\n\n";
			// Stop early: a long book would only be refused for its size afterwards.
			if (text.length > MAX_TEXT_BYTES) break;
		}
		if (!text.trim()) throw noText;
		return text.trim();
	} catch {
		throw noText;
	} finally {
		void pdf?.destroy?.();
	}
}
