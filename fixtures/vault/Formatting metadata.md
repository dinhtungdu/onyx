---
title: Formatting metadata
aliases:
  - Metadata comparison
  - Café 🍃
tags:
  - formatting
  - formatting/metadata
status: draft
rating: 3
published: false
summary: "Literal **bold**, [link](https://example.com), and - [ ] task"
---
# Formatting metadata

Use this separate file to compare front matter in Markup and Lettera. Keep the metadata out of the main formatting sample so its opening fence cannot be confused with a horizontal separator.

The body starts here. Its **bold** text, [link](https://example.com), and task should render normally; the same syntax inside the metadata should remain literal.

- [ ] Body task

Before the body separator.

---

After the body separator.

Editing probes:

1. Show metadata and inspect arrays, Unicode, numbers, booleans, and the quoted string.
2. Change `status: draft` to `status: reviewed`, hide metadata, and reopen it.
3. Undo the change and verify the original metadata and complete body are preserved.
4. Edit and undo a body word; verify metadata remains unchanged.
5. Toggle source mode and return to reading mode; verify the body separator stays distinct from front matter.
