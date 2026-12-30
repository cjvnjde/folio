---
title: Suggested words
description: Let an AI model suggest the next words while you write a note in Folio, take them with one key, and see what a model needs for it.
---

When you stop writing for a moment, Folio can show in pale letters how the sentence could go on. This is **off** until you choose a model for it.

![A sentence that goes on in pale letters after the caret](../images/suggested-words.webp)

## Turn it on

1. [Set up a provider](../ai/set-up.md) if you have none.
2. Open **Settings → AI → Models**, choose the plus beside **Suggested words**, and then a model.
3. Choose **Save models**.

To turn it off, remove the model again. It counts for all your devices.

> [!IMPORTANT]
> While this is on, the title of the note and up to about 2,500 characters around the caret go to your provider **each time you pause**, without a question. The [properties](properties-and-views.md) of the note stay with you. See [what the AI can see](../ai/privacy.md).

## Use it

| To… | Do this |
| --- | --- |
| Take all the words | <kbd>Tab</kbd>, or a click or tap on them |
| Take one word | <kbd>⌥</kbd> <kbd>→</kbd> on a Mac, <kbd>Ctrl</kbd> <kbd>→</kbd> elsewhere |
| Hide them | <kbd>Escape</kbd> |
| Ignore them | Write on. If you type the same words, the others stay |

Undo removes what you took. The words are no part of your note before you take them.

They come only at the end of a line that has some words already, and not in code, equations, tables or properties.

## What the model needs

A model for this has to do four things well:

| It has to… | Otherwise |
| --- | --- |
| Answer in about half a second, without thinking first | You are writing on before the words come |
| Follow instructions exactly. Folio asks it to repeat your last word and go on from there | Often nothing comes, or a word is torn apart, such as “num ber” |
| Use the text above **and below** the caret | The words don't lead to the next paragraph, or copy it |
| Write each of your languages well | Mistakes, or letters of another alphabet |

It needs no tools, doesn't have to see pictures, and a small context is enough. A model that only completes code doesn't fit. Each pause is a request, so look at the price too.

To try a model, start a sentence between two paragraphs, and stop in the middle of it. The words should lead to the paragraph below without repeating it.

Folio says so once if the model doesn't work, and tries again after a minute.
