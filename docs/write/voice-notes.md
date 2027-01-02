---
title: Dictation and voice notes
description: Speak instead of typing in Folio, in a note, the chat or a comment. Your words become text, and a note keeps the recording.
---

Say it instead of typing it. Your words become text at the cursor, in any language, also when you mix several.

| Where | How | What stays |
| --- | --- | --- |
| [In a note](#dictate-into-a-note) | Type `/voice` | The text and the recording |
| [In the chat or a comment](#dictate-into-the-chat-or-a-comment) | The microphone next to the send button | Only the text |

This needs a [voice model](../ai/set-up.md#3-choose-models). With OpenRouter, there is one from the start.

## Dictate into a note

1. Type `/voice` where the words should go.
2. Allow the microphone, the first time.
3. Talk. You can go on writing or open other notes meanwhile. Click the time to pause.
4. Choose **Stop**. The text appears a moment later.

![Dictated text with a small microphone after its last word, and the recorder below it with the level and time of the next one](../images/voice-note.webp)

Click the small microphone after the text to **listen** to the recording, **download** it or **delete** it. The text stays when you delete the recording.

The text is ordinary text, and you can change it as you like. The microphone belongs to its paragraph: it moves along with it, and goes when you delete it. In the Markdown it is a link, `[Dictated 0:28](assets/recording.m4a)`, to a file that other apps can open.

> [!TIP]
> If you discard a recording by mistake, choose **Undo** in the message that appears.

## Dictate into the chat or a comment

Choose the microphone next to the send button, and talk.

![The field of the chat while someone dictates, with the time, the level of the sound and the buttons to discard, stop and send](../images/chat-voice.webp)

- **Stop** puts the words into the field, so that you can change them.
- **Send** sends them right away.
- **Discard** throws them away.

What you typed before stays, and the words go to the cursor. Folio doesn't keep this recording.

## Use your own audio files

Drop an audio file into a note, or attach it. On its own line it gets a full player with its name; inside a sentence, a table cell or a chat reply it becomes a compact inline pill that fills as it plays. Volume and mute live at the top of its menu <kbd>⋯</kbd> and apply across players on this device. **Transcribe**, in the same menu, writes the words below the player. That works with MP3, M4A, AAC, WAV, OGG and FLAC.

**Delete** in the same menu takes the player out of the note.

## On a phone

Keep Folio open and the phone unlocked. Folio keeps the screen on while it records, because a phone can turn off the microphone of an app that you don't see. If that happens, what was recorded until then is saved.

If recording doesn't work on your phone, record with its own app, such as Voice Memos or Recorder, and save the recording as a file. Then type `/voice`. When Folio says that it can't record, choose **Choose a recording**.

## Is it safe?

While you dictate into a note, Folio stores each second on the device. If the browser closes or the battery runs out, the recording is in its note the next time you open Folio. Until it is there, Folio does not sign you out.

- **Without a connection**, the recording waits, and the text follows later.
- **Without Keep me signed in**, a recording is only in the memory of the tab until you stop it. In the chat and in comments, it always is. The browser warns you before you close it too early.
- **If you removed the recording from its note** before the text arrived, put it back with <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd>. The text waits until then.

[What the AI can see](../ai/privacy.md) says what goes to your provider: only the sound.

## If it doesn't work

If you get no text, click the microphone in the note and choose **Try again**. The recording is not touched. In the chat and in comments, **Try again** is in the field.

| You see | What to do |
| --- | --- |
| **Folio may not use the microphone** | Allow it for this site in the settings of the browser, or of the phone. Then choose **Try again** |
| **No sound came from the microphone** | Close Folio completely and open it again. On an iPhone this can happen after the installed app was in the background |
| **A browser only records on a site with HTTPS** | Open Folio [over HTTPS](../install/server.md) |
| **No sound** while you talk | The microphone is muted, or the browser uses another one |
| A player instead of text, or no microphone next to the send button | Turn on AI, and add a model below **Voice** in **Settings → AI → Models** |
| Wrong words, or a language is translated | Try another [voice model](../ai/set-up.md#3-choose-models) |
