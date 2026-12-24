---
title: Voice notes
description: Dictate into a note, the chat or a comment in Folio, get your spoken words as text, and listen to the recording again.
---

Say it instead of typing it. With AI, your words become text at the cursor, and the recording stays behind a small microphone.

## Dictate into a note

1. Type `/voice` where the words should go, or choose **Insert block → Voice note**.
2. Allow the microphone, the first time.
3. Talk. You can go on writing meanwhile. Click the time to pause.
4. Choose **Stop**. The text appears a moment later.

![Dictated text with a small microphone after its last word, and the recorder below it with the level and time of the next one](../images/voice-note.webp)

Click the microphone after the text to **listen** to the recording, **download** it or **delete** it. The text stays when you delete the recording.

You can open other notes while you record. The red dot at the top shows that it goes on, and leads back.

> [!TIP]
> If you discard a recording by mistake, choose **Undo** in the message that appears.

## Change the text

It is ordinary text. The microphone belongs to its paragraph, not to the exact words:

| You… | The microphone |
| --- | --- |
| Correct, rewrite or format the words | Stays |
| Go on writing at the end | Stays behind the last word |
| Press <kbd>Enter</kbd> at the end | Stays, and the new paragraph has none |
| Move the paragraph | Moves along |
| Delete the paragraph | Goes too. Undo brings both back |

In the Markdown it is a link: `[Dictated 0:28](assets/recording.m4a)`. The recording is a file like any other, and other apps can open it.

## Dictate into the chat or a comment

Choose the microphone next to **Send**, and talk. Then choose:

- **Stop** to see the words in the field and change them.
- **Send** to send them right away.
- **Discard** to throw them away.

What you typed before stays, and the words go to the cursor. Here Folio keeps only the text, not the recording.

The microphone is there when Folio has a [voice model](../ai/set-up.md#3-choose-models).

## Good to know

- **Any language.** The model finds out which one you speak, also when you mix several.
- **Long recordings** go to the provider in parts of about ten minutes, cut where nobody speaks.
- **You don't have to wait.** Write on or open another note. The text still goes to its place.
- **Without a connection**, a recording in a note waits, and the text follows later.
- **Without a voice model**, the recording gets a player in the note, and no text.

If something goes wrong, click the microphone in the note and choose **Try again**. The recording is not touched. In the chat and in comments, **Try again** is in the field.

If you removed the recording from its note before the text arrived, open the audio file in the sidebar. The text waits there for you to copy.

## Use your own audio files

Drop an audio file into a note, or attach it. It gets a player with its name. The menu <kbd>⋯</kbd> has **Transcribe**, which writes the words below the player. The player stays. That works with MP3, M4A, AAC, WAV, OGG and FLAC.

**Remove** in the same menu takes the player out of the note.

## On a phone

Keep Folio open and the phone unlocked. Folio keeps the screen on while it records, because a phone can turn off the microphone of an app that you don't see. If that happens, what was recorded until then is saved.

If recording doesn't work on your phone, record with its own app, such as Voice Memos or Recorder, and save the recording as a file. Then type `/voice` and choose **Choose a recording**, or attach it.

## Is it safe?

While you dictate into a note, Folio stores each second on the device. If the browser closes or the battery runs out, the recording is in its note the next time you open Folio.

That needs **Keep me signed in**. [On someone else's computer](../devices/offline.md#on-someone-elses-computer), a recording is only in the memory of the tab until you stop it.

In the chat and in comments, it is always only in the memory of the tab. The browser warns you before you close it too early.

## If it doesn't work

| You see | What to do |
| --- | --- |
| **Folio may not use the microphone** | Allow it for this site in the settings of the browser, or of the phone. Then choose **Try again** |
| **No sound came from the microphone** | Close Folio completely and open it again. On an iPhone this can happen after the installed app was in the background |
| **A browser only records on a site with HTTPS** | Open Folio [over HTTPS](../install/server.md) |
| **No sound from the microphone** while you talk | The microphone is muted, or the browser uses another one |
| A player instead of text, or no microphone next to **Send** | Turn on AI, and check **Voice** for a model in **Settings → AI → Manage models** |
| Wrong words, or a language is translated | Try another [voice model](../ai/set-up.md#3-choose-models) |
