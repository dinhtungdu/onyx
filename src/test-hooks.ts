// Only in test builds (`npm run build -- --test`): hands the e2e script the pi-ai and pi-durable pieces it needs to
// script a faux model and a test tool from `app.plugins.getPlugin('onyx-agent').test`. A release build leaves this file out.
//
// `requireNode` is the plugin's own `require`, the one Obsidian hands to plugin code. The mobile-mode guard scenario uses it
// to prove that a Node load from plugin code is caught.
import * as piAi from "@earendil-works/pi-ai";
import * as piDurable from "@earendil-works/pi-durable";
import * as piSchema from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type OnyxPlugin from "./main.ts";

export function installTestHooks(plugin: OnyxPlugin) {
	(plugin as OnyxPlugin & { test?: unknown }).test = { piAi, piDurable, piSchema, ctx: BACKGROUND_CONTEXT, requireNode: (name: string) => require(name) };
}
