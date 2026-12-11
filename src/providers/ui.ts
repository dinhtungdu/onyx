// Small pieces the settings pages share: list rows, tappable rows, muted rows and error rows. Rows live inside an
// Obsidian `SettingGroup`, so the group draws the card and the dividers; these helpers only fill the row.
import { setIcon, type SettingGroup, type Setting } from "obsidian";

/** Fills `el` as a list row: an optional icon in a fixed slot, a name with a muted line under it, and a chevron. */
export function fillRow(el: HTMLElement, row: { icon?: string; connected?: boolean; name: string; sub?: string }): void {
	el.empty();
	el.addClass("onyx-row");
	if (row.icon) {
		const slot = el.createDiv({ cls: "onyx-row-icon" });
		if (row.connected) slot.addClass("is-connected");
		setIcon(slot, row.icon);
	}
	const text = el.createDiv({ cls: "onyx-row-text" });
	text.createDiv({ cls: "onyx-row-name", text: row.name });
	if (row.sub) text.createDiv({ cls: "onyx-row-sub", text: row.sub });
	setIcon(el.createDiv({ cls: "onyx-row-chevron" }), "chevron-right");
}

/** Makes the whole element a button: focusable, and Enter or Space runs `action`. */
export function onTap(el: HTMLElement, action: () => void): void {
	el.tabIndex = 0;
	el.setAttr("role", "button");
	el.addEventListener("click", action);
	el.addEventListener("keydown", (event) => {
		if (event.key !== "Enter" && event.key !== " ") return;
		event.preventDefault();
		action();
	});
}

/** One quiet line in a group, for an empty group or a hint. */
export function mutedRow(group: SettingGroup, text: string): void {
	group.addSetting((setting) => {
		setting.settingEl.addClass("onyx-muted-row");
		setting.setName(text);
	});
}

/** Makes the row an error: an alert icon and the text in the error color, selectable. */
export function errorRow(setting: Setting, text: string): void {
	const el = setting.settingEl;
	el.empty();
	el.addClass("onyx-providers-error");
	setIcon(el.createDiv({ cls: "onyx-row-icon" }), "alert-circle");
	el.createDiv({ cls: "onyx-error-text", text });
}
