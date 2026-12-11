import { Notice, Plugin, type App } from "obsidian";
import { LocalCredentialStore } from "./engine/credentials.ts";
import { registerChat } from "./chat/index.ts";
import { AlfredChat } from "./engine/alfred.ts";
import { createExtensions } from "./engine/extensions.ts";
import { createOnyxModels } from "./engine/models.ts";
import { OnyxSettingTab } from "./providers/settings-tab.ts";
import { DEFAULT_SETTINGS, type OnyxSettings } from "./settings.ts";

export default class OnyxPlugin extends Plugin {
	settings: OnyxSettings = DEFAULT_SETTINGS;
	readonly credentials = new LocalCredentialStore(this.app);
	/** Every provider, login and model list. The settings tab and the chat view share it. */
	readonly models = createOnyxModels(this.credentials);
	/** The vault's durable Alfred chat. Set before `onload` returns. */
	alfred!: AlfredChat;

	async onload() {
		// Ask the browser to keep the chat when storage runs low. Not awaited: the answer does not change what we do.
		void navigator.storage?.persist?.();
		this.settings = { ...DEFAULT_SETTINGS, ...(await this.loadData()) };
		try {
			this.alfred = await AlfredChat.open({
				databaseName: `onyx-alfred-${this.vaultId()}`,
				models: this.models,
				defaults: () => ({ model: this.settings.defaultModel, effort: this.settings.defaultEffort }),
				extensions: createExtensions(this.app),
				onReport: (report) => console.error("[onyx]", report),
			});
		} catch (error) {
			new Notice(`Onyx could not open its chat database: ${error instanceof Error ? error.message : error}`);
			throw error;
		}
		registerChat(this);
		this.addSettingTab(new OnyxSettingTab(this.app, this));
		await installTestHooks(this);
	}

	onunload() {
		void this.alfred?.close();
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	/** Obsidian's id for this vault. Stable, and different for each vault, unlike the vault's name. */
	private vaultId(): string {
		return (this.app as App & { appId: string }).appId;
	}
}

declare const __ONYX_TEST__: boolean;
async function installTestHooks(plugin: OnyxPlugin) {
	if (!__ONYX_TEST__) return;
	(await import("./test-hooks.ts")).installTestHooks(plugin);
}
