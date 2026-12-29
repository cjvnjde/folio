---
title: Spelling
description: Check the spelling of your notes in Folio in one or several languages, teach it words, and add a dictionary for your language.
---

Folio underlines words that may be wrong. Right-click one and choose the right word at the top of the menu. This works offline too, and what you write never leaves your device for it.

| If you want… | Do this |
| --- | --- |
| Folio to know a name or a special word | Right-click it and choose **Add to dictionary**. It counts for all your devices. **Remove from dictionary** takes it back |
| Another English, or several languages | Choose them under **Settings → Editor → Languages to check**. A word is right when one of them has it |
| A language that is not in the list | [Add its dictionary](#add-a-language) |
| No underlines in one note | [Turn it off there](#turn-it-off-for-one-note) |
| No underlines at all | Turn off **Settings → Editor → Check spelling** |

Code, addresses, tags, properties and words in capitals are not checked. On a phone or a tablet, the device itself checks the spelling. Tap an underlined word there.

## Turn it off for one note

A note full of names, codes or special terms can do without underlines. Click the arrow beside its name at the top of the page and take the check mark away from **Check spelling**. Your other notes are still checked. To check it again, click there once more.

The choice counts on all your devices, also for the check of a phone or a tablet. It is in the note itself, as a [property](properties-and-views.md#properties-that-folio-knows):

```markdown
---
spelling: false
---
```

Put it into a [template](templates.md), and all notes made from it start without underlines.

## Add a language

Folio brings English along, with the spelling of the US and of the UK. For any other language, upload a Hunspell dictionary, the kind that LibreOffice and Firefox use. It is two files with the same name: one ends in `.aff`, the other in `.dic`.

1. Download both files, for example from [the dictionaries of LibreOffice](https://github.com/LibreOffice/dictionaries). Each language has a folder there. Leave out files that start with `hyph` or `th`.
2. Open **Settings → Editor**, click **Upload** beside **Your dictionaries** and choose the two files together.
3. Check the name of the language and click **Add**.

This browser now checks the language. On your other computers, choose it under **Languages to check**. The bin beside a dictionary removes it everywhere.

In languages that build long words, such as German, suggestions can take a few seconds.

## Use the spell check of your browser

Take everything out of **Languages to check**. Your browser then checks with the languages of its own settings. Hold <kbd>Shift</kbd> and right-click a word for its suggestions.

Folio starts like this if your browser is set to a language with the same letters that Folio doesn't have, such as French. With a language in other letters, such as Ukrainian, it checks only the English words.
