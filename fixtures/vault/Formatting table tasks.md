# Formatting table tasks

Checkboxes and simple formatting belong to the cell. Use this disposable sample to check toggling, cell editing and Undo.

| Tasks | Inline styles | Links and literal text |
| --- | --- | --- |
| - [ ] **Review**<br>- [x] *Complete* | **Bold**, *italic*, ~strike~, ~~strike~~, ==highlight==, `code` | [Website](https://example.com) |
| [ ] Follow up | **bold *and italic*** | `- [ ] literal` and \[ ] escaped |

Editing probes:

1. Toggle Review, Undo and Redo; the task text keeps its bold style.
2. Edit a cell, select its text and use Bold/Italic/Strikethrough/Highlight/Inline Code; Undo each action.
3. Use To-do inside the active cell; it must change that cell alone. Undo, then commit and reopen.
4. Type pending text in another cell, then click Review; both edits must reach the correct cells.
5. Return adds another editable cell line; existing checkbox lines still work after saving.
6. Undo all changes and reopen the note; its original Markdown must be intact.
