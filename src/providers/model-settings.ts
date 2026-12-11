// The "Chat" group: "Model" and "Effort" for new chats, the models of connected providers, saved to `plugin.settings`.
// The default applies to new chats only. `OnyxChat` reads it when it opens a conversation, so a chat that exists keeps its model.
import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { SettingGroup, type Setting } from "obsidian";
import type OnyxPlugin from "../main.ts";
import { errorMessage } from "./login-session.ts";
import { errorRow, mutedRow } from "./ui.ts";

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export async function renderModelSettings(el: HTMLElement, plugin: OnyxPlugin, isCurrent: () => boolean): Promise<void> {
	let available: Model<Api>[] = [];
	let failure: string | undefined;
	try {
		available = [...(await plugin.models.getAvailable())];
	} catch (error) {
		failure = `Could not list models. ${errorMessage(error)}`;
	}
	if (!isCurrent()) return;
	const name = (provider: string) => plugin.models.getProvider(provider)?.name ?? provider;
	available.sort((a, b) => name(a.provider).localeCompare(name(b.provider)) || a.name.localeCompare(b.name));
	el.empty();

	const { settings } = plugin;
	const chosen = () => available.find((m) => m.provider === settings.defaultModel?.provider && m.id === settings.defaultModel?.modelId);

	const group = new SettingGroup(el).setHeading("Chat");
	if (failure) {
		group.addSetting((setting) => errorRow(setting, failure));
		return;
	}
	if (!available.length) {
		mutedRow(group, "Connect a provider below first.");
		return;
	}
	let modelRow!: Setting;
	let effortRow!: Setting;
	group.addSetting((setting) => (modelRow = setting)).addSetting((setting) => (effortRow = setting));
	modelRow.setName("Model").setDesc("For new chats. The open chat keeps its model.");
	effortRow.setName("Effort");
	for (const row of [modelRow, effortRow]) row.settingEl.addClass("onyx-select-row");
	const select = modelRow.controlEl.createEl("select", { cls: "dropdown onyx-providers-model" });
	select.createEl("option", { value: "", text: "Automatic" });
	let optGroup: HTMLOptGroupElement | undefined;
	let groupProvider = "";
	available.forEach((model, index) => {
		if (!optGroup || groupProvider !== model.provider) {
			groupProvider = model.provider;
			optGroup = select.createEl("optgroup", { attr: { label: name(model.provider) } });
		}
		optGroup.createEl("option", { value: String(index), text: model.name });
	});
	// A saved default whose provider is no longer connected stays visible instead of silently changing.
	if (settings.defaultModel && !chosen()) {
		select.createEl("option", { value: "kept", text: `${settings.defaultModel.provider}/${settings.defaultModel.modelId} (not connected)` });
		select.value = "kept";
	} else {
		const current = chosen();
		select.value = current ? String(available.indexOf(current)) : "";
	}

	const renderEffort = () => {
		effortRow.controlEl.empty();
		const model = chosen() ?? (settings.defaultModel ? undefined : available[0]);
		const levels: ModelThinkingLevel[] = model ? getSupportedThinkingLevels(model) : [];
		const effort = effortRow.controlEl.createEl("select", { cls: "dropdown onyx-providers-effort" });
		effort.createEl("option", { value: "", text: "Default" });
		for (const level of levels) effort.createEl("option", { value: level, text: cap(level) });
		effort.value = settings.defaultEffort && levels.includes(settings.defaultEffort) ? settings.defaultEffort : "";
		effort.disabled = levels.length === 0;
		effort.addEventListener("change", () => {
			settings.defaultEffort = (effort.value || undefined) as ModelThinkingLevel | undefined;
			void plugin.saveSettings();
		});
	};
	renderEffort();

	select.addEventListener("change", () => {
		if (select.value === "kept") return;
		const model = select.value ? available[Number(select.value)] : undefined;
		settings.defaultModel = model ? { provider: model.provider, modelId: model.id } : undefined;
		if (model && settings.defaultEffort) settings.defaultEffort = clampThinkingLevel(model, settings.defaultEffort);
		void plugin.saveSettings();
		renderEffort();
	});
}
