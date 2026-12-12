// Only in test builds (`npm run build -- --test`): hands the e2e script the pi-ai and pi-durable pieces it needs to
// script a faux model and a test tool from `app.plugins.getPlugin('onyx-agent').test`. A release build leaves this file out.
//
// `requireNode` is the plugin's own `require`, the one Obsidian hands to plugin code. The mobile-mode guard scenario uses it
// to prove that a Node load from plugin code is caught.
import * as piAi from "@earendil-works/pi-ai";
import * as piDurable from "@earendil-works/pi-durable";
import * as piSchema from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import * as webSearch from "./engine/tools/web-search.ts";
import * as webTools from "./engine/tools/web.ts";
import { platformFetch } from "./fetch.ts";
import { STREAMING_ROUTES } from "./mobile-fetch.ts";
import type OnyxPlugin from "./main.ts";

export function installTestHooks(plugin: OnyxPlugin) {
	// A scenario that reloads the plugin mid-run needs its scripted model back before the chat resumes, so it keeps the faux provider on `window`.
	const faux = (window as unknown as { __onyxFaux?: { provider: Parameters<OnyxPlugin["models"]["setProvider"]>[0] } }).__onyxFaux;
	if (faux) plugin.models.setProvider(faux.provider);
	(plugin as OnyxPlugin & { test?: unknown }).test = { piAi, piDurable, piSchema, ctx: BACKGROUND_CONTEXT, webSearch, webTools, requireNode: (name: string) => require(name), platformFetch, streamingRoutes: STREAMING_ROUTES };
}
