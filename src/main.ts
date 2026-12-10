import { Notice, Plugin } from "obsidian";
import { FileCredentialStore } from "./engine/credentials.ts";
import { AlfredChat } from "./engine/alfred.ts";
import { createExtensions } from "./engine/extensions.ts";
import { alfredDatabasePath } from "./engine/home.ts";
import { createOnyxModels } from "./engine/models.ts";
import { OnyxSettingTab } from "./providers/settings-tab.ts";
import { DEFAULT_SETTINGS, type OnyxSettings } from "./settings.ts";

export default class OnyxPlugin extends Plugin {
	settings: OnyxSettings = DEFAULT_SETTINGS;
	readonly credentials = new FileCredentialStore();
	/** Every provider, login and model list. The settings tab and the chat view share it. */
	readonly models = createOnyxModels(this.credentials);
	/** The vault's durable Alfred chat. Set before `onload` returns. */
	alfred!: AlfredChat;

	async onload() {
		this.settings = { ...DEFAULT_SETTINGS, ...(await this.loadData()) };
		try {
			this.alfred = await AlfredChat.open({
				databasePath: alfredDatabasePath(this.vaultBasePath()),
				models: this.models,
				defaults: () => ({ model: this.settings.defaultModel, effort: this.settings.defaultEffort }),
				extensions: createExtensions(this.app),
				onReport: (report) => console.error("[onyx]", report),
			});
		} catch (error) {
			new Notice(`Onyx could not open its chat database: ${error instanceof Error ? error.message : error}`);
			throw error;
		}
		// Other threads: register the chat view here (this.registerView(...), this.addRibbonIcon(...)).
		this.addSettingTab(new OnyxSettingTab(this.app, this));
		await installTestHooks(this);
	}

	onunload() {
		void this.alfred?.close();
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	private vaultBasePath(): string {
		const adapter = this.app.vault.adapter as { getBasePath?: () => string };
		if (!adapter.getBasePath) throw new Error("Onyx needs a vault on disk.");
		return adapter.getBasePath();
	}
}

declare const __ONYX_TEST__: boolean;
async function installTestHooks(plugin: OnyxPlugin) {
	if (!__ONYX_TEST__) return;
	(await import("./test-hooks.ts")).installTestHooks(plugin);
}
