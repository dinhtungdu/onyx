import { Notice, Plugin, type App } from "obsidian";
import { LocalCredentialStore } from "./engine/credentials.ts";
import { registerChat } from "./chat/index.ts";
import { OnyxChat } from "./engine/onyx-chat.ts";
import { createExtensions } from "./engine/extensions.ts";
import { createOnyxModels } from "./engine/models.ts";
import { OnyxSettingTab } from "./providers/settings-tab.ts";
import { DEFAULT_SETTINGS, type OnyxSettings } from "./settings.ts";

export default class OnyxPlugin extends Plugin {
	settings: OnyxSettings = DEFAULT_SETTINGS;
	readonly credentials = new LocalCredentialStore(this.app);
	/** Every provider, login and model list. The settings tab and the chat view share it. */
	readonly models = createOnyxModels(this.credentials);
	/** The vault's durable chat. Set once `ready` resolves, which is just after the layout is ready. */
	chat!: OnyxChat;
	/** Resolves with the chat when its database is open. Anything that needs the chat before then waits on this. */
	ready!: Promise<OnyxChat>;

	async onload() {
		// Ask the browser to keep the chat when storage runs low. Not awaited: the answer does not change what we do.
		void navigator.storage?.persist?.();
		const loaded = this.loadData().then((data) => void (this.settings = { ...DEFAULT_SETTINGS, ...data }));
		// Set before the view is registered: Obsidian can reopen an Onyx view that was already on screen as soon as it is registered.
		// Opening the database waits for the disk, which is slow on a phone, so Obsidian's start does not wait for it.
		this.ready = loaded.then(() => new Promise<void>((resolve) => this.app.workspace.onLayoutReady(resolve))).then(() => this.openChat());
		this.ready.catch(() => {}); // openChat already told the user
		await loaded;
		registerChat(this);
		this.addSettingTab(new OnyxSettingTab(this.app, this));
		await installTestHooks(this);
	}

	onunload() {
		void this.ready?.then((chat) => chat.close(), () => {});
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	private async openChat() {
		try {
			this.chat = await OnyxChat.open({
				databaseName: `onyx-chat-${this.vaultId()}`,
				models: this.models,
				defaults: () => ({ model: this.settings.defaultModel, effort: this.settings.defaultEffort }),
				extensions: createExtensions(this.app),
				onReport: (report) => console.error("[onyx]", report),
			});
			return this.chat;
		} catch (error) {
			new Notice(`Onyx could not open its chat database: ${error instanceof Error ? error.message : error}`);
			throw error;
		}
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
