// esbuild `inject` file. A named export `fetch` replaces every bare `fetch` in the bundle, and `__onyxFetch` is
// what the `globalThis.fetch` define points at. Both are the platform fetch.
import { platformFetch } from "../fetch.ts";

export { platformFetch as fetch };
export const __onyxFetch = platformFetch;
