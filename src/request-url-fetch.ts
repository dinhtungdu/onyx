// A fetch over Obsidian's `requestUrl`, for Android, where there is no Node. It is the fallback (see mobile-fetch.ts)
// for hosts whose CORS blocks the WebView's fetch, because `requestUrl` is not subject to CORS. It cannot stream or be
// cancelled: the whole body arrives at once, and an abort rejects the fetch while the request finishes unseen.
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";

type RequestUrl = (request: RequestUrlParam) => Promise<RequestUrlResponse>;

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
// requestUrl sets these itself.
const SKIPPED_HEADERS = new Set(["content-length", "host"]);

function abortError(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException("This operation was aborted", "AbortError");
}

async function bodyToBytes(body: unknown, headers: Headers): Promise<string | ArrayBuffer | undefined> {
	if (body === undefined || body === null) return undefined;
	if (typeof body === "string") return body;
	if (body instanceof URLSearchParams) {
		if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
		return body.toString();
	}
	if (body instanceof ArrayBuffer) return body;
	if (ArrayBuffer.isView(body)) return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
	// Blob, FormData and ReadableStream: let a Response read them, which also sets the multipart content type.
	const response = new Response(body as BodyInit);
	const type = response.headers.get("content-type");
	if (type && !headers.has("content-type")) headers.set("content-type", type);
	return response.arrayBuffer();
}

export function createRequestUrlFetch(requestUrl: RequestUrl): typeof fetch {
	return async (input, init = {}) => {
		const request = input instanceof Request ? input : undefined;
		const method = (init.method ?? request?.method ?? "GET").toUpperCase();
		const headers = new Headers(init.headers ?? request?.headers);
		const signal = init.signal ?? request?.signal ?? undefined;
		const url = request ? request.url : String(input);
		if (signal?.aborted) throw abortError(signal);
		const body = await bodyToBytes(init.body ?? (request ? await request.arrayBuffer() : undefined), headers);

		const outgoing: Record<string, string> = {};
		headers.forEach((value, key) => {
			if (!SKIPPED_HEADERS.has(key)) outgoing[key] = value;
		});
		const sent = requestUrl({ url, method, headers: outgoing, body, throw: false });
		let onAbort!: () => void;
		const aborted = new Promise<never>((_, reject) => {
			onAbort = () => reject(abortError(signal!));
			signal?.addEventListener("abort", onAbort, { once: true });
		});
		let result: RequestUrlResponse;
		try {
			result = await (signal ? Promise.race([sent, aborted]) : sent);
		} catch (error) {
			if (signal?.aborted) throw error;
			throw new TypeError(`fetch failed: ${error instanceof Error ? error.message : error}`, { cause: error });
		} finally {
			signal?.removeEventListener("abort", onAbort);
			sent.catch(() => {}); // an aborted request may still fail later; nobody is listening
		}

		const responseHeaders = new Headers();
		for (const [key, value] of Object.entries(result.headers)) responseHeaders.set(key, value);
		// The body is already decoded, so these would describe bytes the caller never sees.
		responseHeaders.delete("content-encoding");
		responseHeaders.delete("content-length");
		const response = new Response(NULL_BODY_STATUS.has(result.status) || method === "HEAD" ? null : result.arrayBuffer, {
			status: result.status,
			headers: responseHeaders,
		});
		Object.defineProperty(response, "url", { value: url });
		return response;
	};
}
