// A fetch over node:http and node:https. Obsidian's own fetch is blocked by CORS for the model providers, and Node
// has no such limit. The build swaps this in for bare `fetch` and `globalThis.fetch` inside the bundle (see
// esbuild.config.mjs), so pi-ai's OAuth flows and every provider SDK use it without being changed.
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import type { Readable } from "node:stream";

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
const MAX_REDIRECTS = 20;

function abortError(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException("This operation was aborted", "AbortError");
}

async function bodyToBuffer(body: unknown, headers: Headers): Promise<Buffer | undefined> {
	if (body === undefined || body === null) return undefined;
	if (typeof body === "string") return Buffer.from(body);
	if (body instanceof URLSearchParams) {
		if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
		return Buffer.from(body.toString());
	}
	if (body instanceof ArrayBuffer) return Buffer.from(body);
	if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
	// Blob, FormData and ReadableStream: let a Response read them, which also sets the multipart content type.
	const response = new Response(body as BodyInit);
	const type = response.headers.get("content-type");
	if (type && !headers.has("content-type")) headers.set("content-type", type);
	return Buffer.from(await response.arrayBuffer());
}

function decode(res: http.IncomingMessage): Readable {
	const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
	if (encoding === "gzip" || encoding === "x-gzip") return res.pipe(zlib.createGunzip());
	if (encoding === "deflate") return res.pipe(zlib.createInflate());
	if (encoding === "br") return res.pipe(zlib.createBrotliDecompress());
	return res;
}

function toWebStream(source: Readable, signal: AbortSignal | undefined, req: http.ClientRequest): ReadableStream<Uint8Array> {
	// Built from the global ReadableStream, not node:stream/web's: inside Electron's renderer only the global class
	// is accepted as a Response body.
	let onAbort: (() => void) | undefined;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			source.on("data", (chunk: Buffer) => {
				controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
				if (controller.desiredSize !== null && controller.desiredSize <= 0) source.pause();
			});
			source.on("end", () => controller.close());
			source.on("error", (error) => controller.error(error));
			// A server that closes early surfaces as "aborted" on the raw response, not as an end.
			source.on("close", () => {
				if (!source.readableEnded) controller.error(new TypeError("terminated"));
			});
			if (signal) {
				onAbort = () => {
					const reason = abortError(signal);
					controller.error(reason);
					req.destroy(reason instanceof Error ? reason : undefined);
				};
				signal.addEventListener("abort", onAbort, { once: true });
			}
		},
		pull() {
			source.resume();
		},
		cancel() {
			if (signal && onAbort) signal.removeEventListener("abort", onAbort);
			req.destroy();
		},
	});
}

export async function nodeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
	const request = input instanceof Request ? input : undefined;
	const method = (init.method ?? request?.method ?? "GET").toUpperCase();
	const headers = new Headers(init.headers ?? request?.headers);
	const signal = init.signal ?? request?.signal ?? undefined;
	const redirect = init.redirect ?? request?.redirect ?? "follow";
	let url = new URL(request ? request.url : String(input));
	const body = await bodyToBuffer(init.body ?? (request ? await request.arrayBuffer() : undefined), headers);

	for (let hops = 0; ; hops++) {
		if (signal?.aborted) throw abortError(signal);
		if (url.protocol !== "http:" && url.protocol !== "https:") throw new TypeError(`Unsupported protocol ${url.protocol}`);
		const outgoing: Record<string, string> = {};
		headers.forEach((value, key) => (outgoing[key] = value));
		if (body && !headers.has("content-length")) outgoing["content-length"] = String(body.length);

		const { req, res } = await new Promise<{ req: http.ClientRequest; res: http.IncomingMessage }>((resolve, reject) => {
			const transport = url.protocol === "https:" ? https : http;
			const req = transport.request(url, { method, headers: outgoing }, (res) => resolve({ req, res }));
			const onAbort = () => req.destroy();
			signal?.addEventListener("abort", onAbort, { once: true });
			req.on("close", () => signal?.removeEventListener("abort", onAbort));
			req.on("error", (error) => reject(signal?.aborted ? abortError(signal) : new TypeError(`fetch failed: ${error.message}`, { cause: error })));
			req.end(body);
		});

		const status = res.statusCode ?? 0;
		const location = res.headers.location;
		if (location && [301, 302, 303, 307, 308].includes(status) && redirect !== "manual") {
			res.resume();
			if (redirect === "error") throw new TypeError("fetch failed: unexpected redirect");
			if (hops >= MAX_REDIRECTS) throw new TypeError("fetch failed: too many redirects");
			const next = new URL(location, url);
			if (next.origin !== url.origin) headers.delete("authorization");
			if (status === 303 || ((status === 301 || status === 302) && method === "POST")) {
				// The body is dropped and the method becomes GET, as in the Fetch spec.
				return nodeFetch(next, { method: "GET", headers, signal, redirect }).then((r) => markRedirected(r, next));
			}
			url = next;
			continue;
		}

		const responseHeaders = new Headers();
		for (const [key, value] of Object.entries(res.headers)) {
			if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
			else if (value !== undefined) responseHeaders.set(key, value);
		}
		const encoded = res.headers["content-encoding"];
		if (encoded) {
			responseHeaders.delete("content-encoding");
			responseHeaders.delete("content-length");
		}
		const stream = NULL_BODY_STATUS.has(status) || method === "HEAD" ? null : toWebStream(decode(res), signal, req);
		if (stream === null) res.resume();
		const response = new Response(stream, { status, statusText: res.statusMessage ?? "", headers: responseHeaders });
		Object.defineProperty(response, "url", { value: url.href });
		return response;
	}
}

function markRedirected(response: Response, _to: URL): Response {
	Object.defineProperty(response, "redirected", { value: true });
	return response;
}
