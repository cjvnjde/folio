---
title: Suggested words
description: Let an AI model suggest the next words while you write a note in Folio, take them with one key, and choose a model that is fast enough.
---

When you stop writing for a moment, Folio can show in pale letters how the sentence could go on. This is **off** until you choose a model for it.

## Turn it on

1. [Set up a provider](../ai/set-up.md) if you have none.
2. Open **Settings → AI**, choose the plus beside **Suggested words**, and then a model.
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

## Choose a model

Take a small, fast one that can answer without thinking. On OpenRouter, `openai/gpt-6-luna` needs about half a second, and a thousand suggestions cost about $0.10. With a slow model, you are writing on before the words come.

Folio says so once if the model doesn't work, and tries again after a minute.
