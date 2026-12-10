// "Default model for new chats" and "Effort": the models of connected providers, saved to `plugin.settings`.
// The default applies to new chats only. `AlfredChat` reads it when it opens a conversation, so a chat that exists keeps its model.
import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Setting } from "obsidian";
import type OnyxPlugin from "../main.ts";
import { errorMessage } from "./login-session.ts";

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

	const modelRow = new Setting(el)
		.setName("Default model for new chats")
		.setDesc(failure ?? (available.length ? "Models of connected providers. The open chat keeps its model." : "Connect a provider below to choose a model."));
	const select = modelRow.controlEl.createEl("select", { cls: "dropdown onyx-providers-model" });
	select.createEl("option", { value: "", text: "Automatic (first available model)" });
	let group: HTMLOptGroupElement | undefined;
	let groupProvider = "";
	available.forEach((model, index) => {
		if (!group || groupProvider !== model.provider) {
			groupProvider = model.provider;
			group = select.createEl("optgroup", { attr: { label: name(model.provider) } });
		}
		group.createEl("option", { value: String(index), text: model.name });
	});
	// A saved default whose provider is no longer connected stays visible instead of silently changing.
	if (settings.defaultModel && !chosen()) {
		select.createEl("option", { value: "kept", text: `${settings.defaultModel.provider}/${settings.defaultModel.modelId} (not connected)` });
		select.value = "kept";
	} else {
		const current = chosen();
		select.value = current ? String(available.indexOf(current)) : "";
	}

	const effortEl = el.createDiv();
	const renderEffort = () => {
		effortEl.empty();
		const model = chosen() ?? (settings.defaultModel ? undefined : available[0]);
		const levels: ModelThinkingLevel[] = model ? getSupportedThinkingLevels(model) : [];
		const row = new Setting(effortEl).setName("Effort").setDesc("How hard the model thinks in new chats. Levels depend on the model.");
		const effort = row.controlEl.createEl("select", { cls: "dropdown onyx-providers-effort" });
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
