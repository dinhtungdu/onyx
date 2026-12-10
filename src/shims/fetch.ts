// esbuild `inject` file. A named export `fetch` replaces every bare `fetch` in the bundle, and `__onyxFetch` is
// what the `globalThis.fetch` define points at. Both are the Node fetch.
import { nodeFetch } from "../node-fetch.ts";

export { nodeFetch as fetch };
export const __onyxFetch = nodeFetch;
