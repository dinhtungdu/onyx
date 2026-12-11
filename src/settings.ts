// Plugin settings, saved in Obsidian's data.json. They hold no secrets: credentials live in `LocalCredentialStore`.
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

export interface OnyxSettings {
	/** The model a new chat starts with. Unset: the first model of a connected provider. */
	defaultModel?: { provider: string; modelId: string };
	defaultEffort?: ModelThinkingLevel;
}

export const DEFAULT_SETTINGS: OnyxSettings = {};
