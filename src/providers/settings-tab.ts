// The Onyx settings tab (id "onyx-agent"): the default model, then every provider in `plugin.models`, grouped as Connected and
// Not configured. Nothing here is a fixed provider list. A provider opens its own page for sign-in, key and disconnect.
import type { Provider } from "@earendil-works/pi-ai";
import { PluginSettingTab, Setting, type App } from "obsidian";
import type OnyxPlugin from "../main.ts";
import { deviceId } from "./device-id.ts";
import { ProviderManager } from "./manager.ts";
import { renderModelSettings } from "./model-settings.ts";
import { ProviderDetail, statusLabel } from "./provider-detail.ts";
import { oauthFor } from "./sign-in-ways.ts";

export class OnyxSettingTab extends PluginSettingTab {
	private readonly manager: ProviderManager;
	private detail?: ProviderDetail;
	private search = "";
	private listEl?: HTMLElement;
	private notice?: HTMLElement;
	private run = 0;

	constructor(app: App, private readonly plugin: OnyxPlugin) {
		super(app, plugin);
		this.manager = new ProviderManager(
			plugin.models,
			plugin.credentials,
			{ changed: () => app.workspace.trigger("onyx:providers-changed"), busy: () => this.detail?.render() },
			{ agentName: "Onyx", getDeviceId: () => deviceId(app) },
		);
	}

	display(): void {
		this.detail?.dispose();
		this.detail = undefined;
		const run = ++this.run;
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("onyx-providers");

		const modelEl = containerEl.createDiv();
		new Setting(containerEl).setName("Providers").setHeading();
		new Setting(containerEl).setName("Find a provider").addSearch((search) => {
			search.setPlaceholder("Find a provider").setValue(this.search).onChange((value) => {
				this.search = value;
				this.renderList();
			});
			search.inputEl.ariaLabel = "Find a provider";
		});
		this.notice = containerEl.createDiv({ cls: "onyx-providers-error" });
		this.listEl = containerEl.createDiv();
		containerEl.createDiv({
			cls: "setting-item-description onyx-providers-footer",
			text: "Credentials stay on this device, in Obsidian's local storage for this vault. Provider billing and subscription terms apply. Choose the model and effort for new chats above.",
		});

		this.renderList();
		void this.manager.refresh().then((error) => {
			if (run !== this.run) return;
			this.notice?.setText(error ?? "");
			this.renderList();
			void renderModelSettings(modelEl, this.plugin, () => run === this.run);
		});
	}

	hide(): void {
		this.run++;
		this.detail?.dispose();
		this.detail = undefined;
	}

	private renderList(): void {
		const el = this.listEl;
		if (!el) return;
		el.empty();
		if (!this.manager.loaded) {
			el.createDiv({ cls: "setting-item-description", text: "Loading providers…" });
			return;
		}
		const query = this.search.trim().toLowerCase();
		const providers = [...this.plugin.models.getProviders()]
			.filter((p) => !query || p.name.toLowerCase().includes(query) || p.id.toLowerCase().includes(query))
			.sort((a, b) => a.name.localeCompare(b.name));
		for (const connected of [true, false]) {
			const group = providers.filter((p) => !!this.manager.statuses.get(p.id)?.connected === connected);
			new Setting(el).setName(connected ? "Connected" : "Not configured").setHeading();
			if (!group.length) el.createDiv({ cls: "setting-item-description", text: query ? "No matching providers" : connected ? "No connected providers yet" : "No providers" });
			for (const provider of group) this.renderRow(el, provider, connected);
		}
	}

	private renderRow(el: HTMLElement, provider: Provider, connected: boolean): void {
		const setting = new Setting(el)
			.setName(provider.name)
			.setDesc(connected ? (statusLabel(this.manager.statuses.get(provider.id)) ?? "Connected") : this.methods(provider))
			.addButton((button) => button.setButtonText(connected ? "Manage" : "Set up").onClick(() => this.open(provider)));
		setting.settingEl.dataset.provider = provider.id;
	}

	/** What a not configured provider accepts, like Markup: "Subscription sign-in · API key". */
	private methods(provider: Provider): string {
		const oauth = oauthFor(provider);
		const { apiKey } = provider.auth;
		const methods: string[] = [];
		if (oauth) methods.push(oauth.isSubscription ? "Subscription sign-in" : "Sign-in");
		if (apiKey?.login) methods.push("API key");
		return methods.length ? methods.join(" · ") : "Provider-managed access";
	}

	private open(provider: Provider): void {
		this.run++;
		this.containerEl.empty();
		const el = this.containerEl.createDiv();
		this.detail = new ProviderDetail(el, provider, this.manager, () => this.display());
		this.detail.render();
	}
}
