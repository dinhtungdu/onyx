// The Onyx settings tab (id "onyx-agent"): the default model, then every provider in `plugin.models`, grouped as Connected and
// Not configured. Nothing here is a fixed provider list. A provider opens its own page for sign-in, key and disconnect.
import type { Provider } from "@earendil-works/pi-ai";
import { PluginSettingTab, SettingGroup, type App } from "obsidian";
import type OnyxPlugin from "../main.ts";
import { deviceId } from "./device-id.ts";
import { ProviderManager } from "./manager.ts";
import { renderModelSettings } from "./model-settings.ts";
import { ProviderDetail, statusLabel } from "./provider-detail.ts";
import { oauthFor } from "./sign-in-ways.ts";
import { errorRow, fillRow, mutedRow, onTap } from "./ui.ts";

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
		new SettingGroup(containerEl).setHeading("Providers").addSearch((search) => {
			search.setPlaceholder("Find a provider").setValue(this.search).onChange((value) => {
				this.search = value;
				this.renderList();
			});
			search.inputEl.ariaLabel = "Find a provider";
		});
		this.notice = containerEl.createDiv();
		this.listEl = containerEl.createDiv({ cls: "onyx-providers-list" });
		containerEl.createDiv({
			cls: "onyx-providers-footnote",
			text: "Keys and sign-ins stay on this device, for this vault only. Provider terms and billing apply.",
		});

		this.renderList();
		void this.manager.refresh().then((error) => {
			if (run !== this.run) return;
			this.notice?.empty();
			if (error && this.notice) new SettingGroup(this.notice).addSetting((setting) => errorRow(setting, error));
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
			el.createDiv({ cls: "onyx-providers-footnote", text: "Loading providers…" });
			return;
		}
		const query = this.search.trim().toLowerCase();
		const providers = [...this.plugin.models.getProviders()]
			.filter((p) => !query || p.name.toLowerCase().includes(query) || p.id.toLowerCase().includes(query))
			.sort((a, b) => a.name.localeCompare(b.name));
		for (const connected of [true, false]) {
			const rows = providers.filter((p) => !!this.manager.statuses.get(p.id)?.connected === connected);
			const group = new SettingGroup(el).setHeading(connected ? "Connected" : "Not configured");
			if (!rows.length) mutedRow(group, query ? "No matching providers" : connected ? "No connected providers yet" : "No providers");
			for (const provider of rows) this.renderRow(group, provider, connected);
		}
	}

	private renderRow(group: SettingGroup, provider: Provider, connected: boolean): void {
		group.addSetting((setting) => {
			const el = setting.settingEl;
			el.dataset.provider = provider.id;
			fillRow(el, {
				icon: connected ? "circle-check" : oauthFor(provider) ? "user-round" : "key-round",
				connected,
				name: provider.name,
				sub: connected ? (statusLabel(this.manager.statuses.get(provider.id)) ?? "Connected") : this.methods(provider),
			});
			onTap(el, () => this.open(provider));
		});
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
		this.containerEl.scrollTop = 0;
		const el = this.containerEl.createDiv();
		this.detail = new ProviderDetail(el, provider, this.manager, () => this.display());
		this.detail.render();
	}
}
