# Formatting comparison

Use this unchanged file in Markup and Lettera. Keep the caret outside a sample to inspect its rendered state, then edit it, move away, and undo.

## 01 Paragraphs

A short paragraph with punctuation, café, Tiếng Việt, and 🍃.

A longer paragraph wraps naturally across the writing surface. Every continuation should align with the first word, and selecting or editing a sentence should not make the surrounding text jump unexpectedly.

Soft line one
soft line two.

Hard line one  
hard line two.

## 02 Headings

# Heading one
## Heading two
### Heading three
#### Heading four
##### Heading five
###### Heading six

Setext heading one
==================

Setext heading two
------------------

## 03 Inline styles

Plain **bold**, __alternate bold__, *italic*, _alternate italic_, and ***bold italic***.

Plain ~strikethrough~, ~~strikethrough~~, ==highlight==, and `inline code`.

Nested **bold with *italic* inside** and *italic with **bold** inside*.

Literal escaped \*stars\*, \_underscores\_, and \~tildes\~; identifier_with_underscores.

## 04 Links

[Example link](https://example.com) and [a long linked phrase that can wrap onto another line](https://example.com/long).

https://example.com/path?from=note and writer@example.com.

[[Small rituals]] and [[Small rituals|Wiki alias]].

[Reference link][example]

[example]: https://example.com "Example title"

## 05 Lists

- First bullet
- A bullet with enough text to wrap onto another visual line so the hanging indentation can be compared with the first word rather than with the bullet marker.
  - Nested bullet
    - Deeply nested bullet
- Last bullet

1. First numbered item
2. A numbered item with enough text to wrap onto another visual line so the hanging indentation can be checked against the first word of this item.
   1. Nested numbered item
   2. Next nested item
10. Two digit item

- [ ] Incomplete task
- [x] Completed task
  - [ ] Nested task
- [ ] Task with **bold** text and a [link](https://example.com)

## 06 Quotes

> A short quote.
> A quote with enough text to wrap onto another line and show whether the quote bar and the continuation indent stay together while editing.
>
> Second paragraph in the same quote.
>> Nested quote.

## 07 Code

Inline `let value = 42` and ``code containing ` a backtick``.

```swift
let greeting = "Hello"
if greeting.isEmpty {
    print("Nothing here")
}
```

~~~
Literal **bold**, #tag, and [link](https://example.com).
~~~

    Indented code block
    keeps **literal** syntax.

## 08 Separators

Before the first separator.

---

Between separators.

***

Between separators again.

___

After the last separator.

## 09 Tables

| Left | Center | Right |
| :--- | :---: | ---: |
| Short | Middle | 42 |
| Longer value | **Bold** | 1,234 |
| [Link](https://example.com) | `code` | escaped \| pipe |

## 10 Images and tags

![Local image](Formatting-assets/image.png)

![[Formatting-assets/image.png]]

[[Formatting-assets/image.png|Image file]]

#formatting #formatting/nested and literal `#not-a-tag`.

## 11 Footnotes

A sentence with a footnote[^sample].

[^sample]: The footnote contains **bold** text and a [link](https://example.com).

## 12 Math

Inline $E = mc^2$ in a sentence.

$$
\frac{a}{b} + \sqrt{x}
$$

## 13 Callouts

> [!NOTE]
> A note callout with **bold** text.

> [!TIP]
> A helpful tip.

> [!IMPORTANT]
> An important detail.

> [!WARNING]
> A warning.

> [!CAUTION]
> A caution.

## 14 Editing probes

Select this phrase for bold, italic, highlight, and link actions; undo each action before the next.

- Continue this bullet with Return, indent with Tab, outdent with Shift-Tab, and exit an empty item with Return.

1. Continue this numbered item with Return and check numbering.

- [ ] Toggle this task and undo it.

> Continue this quote with Return and exit an empty quote.

End of comparison. Leave the caret here to inspect hidden syntax elsewhere.
