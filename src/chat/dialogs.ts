// The two dialogs the header menu opens: a searchable model picker and the delete confirmation.
import type { Api, Model } from "@earendil-works/pi-ai";
import { FuzzySuggestModal, Modal, Setting, setIcon, type App, type FuzzyMatch } from "obsidian";

/** One list for every connected provider, so a long catalog such as OpenRouter's can be searched. */
export class ModelPicker extends FuzzySuggestModal<Model<Api>> {
	constructor(
		app: App,
		private readonly models: readonly Model<Api>[],
		private readonly providerName: (id: string) => string,
		private readonly current: { provider: string; modelId: string } | undefined,
		private readonly choose: (model: Model<Api>) => void,
	) {
		super(app);
		this.limit = 200;
		this.setPlaceholder(`Search ${models.length} models`);
		this.emptyStateText = "No models match.";
		this.modalEl.addClass("onyx-chat-picker");
	}

	getItems() {
		return [...this.models].sort((a, b) => this.providerName(a.provider).localeCompare(this.providerName(b.provider)) || label(a).localeCompare(label(b)));
	}

	getItemText(model: Model<Api>) {
		return `${this.providerName(model.provider)} ${label(model)}`;
	}

	renderSuggestion({ item }: FuzzyMatch<Model<Api>>, el: HTMLElement) {
		el.addClass("onyx-chat-pick");
		el.createSpan({ cls: "onyx-chat-pick-name", text: label(item) });
		el.createSpan({ cls: "onyx-chat-pick-provider", text: this.providerName(item.provider) });
		if (this.current?.provider === item.provider && this.current.modelId === item.id) setIcon(el.createSpan({ cls: "onyx-chat-pick-check" }), "check");
	}

	onChooseItem(model: Model<Api>) {
		this.choose(model);
	}
}

export function label(model: Pick<Model<Api>, "id" | "name">) {
	return model.name || model.id;
}

/** Markup's wording for deleting the one chat. */
export class ConfirmDelete extends Modal {
	constructor(
		app: App,
		private readonly confirm: () => void,
	) {
		super(app);
	}

	onOpen() {
		this.setTitle("Delete Alfred's chat history?");
		this.contentEl.createEl("p", {
			text: "Stops the current response and cancels queued messages. Permanently removes this chat's messages on this device. Your notes stay intact.",
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText("Delete & Start Fresh")
					.setWarning()
					.onClick(() => {
						this.close();
						this.confirm();
					}),
			);
	}

	onClose() {
		this.contentEl.empty();
	}
}
