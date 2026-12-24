---
title: Voice notes
description: Record a voice note in Folio, keep the audio beside your note, and get the spoken words as text you can edit.
---

Say it instead of typing it. The recording stays beside the note, and with AI you get the words as text below it.

## Record

1. Type `/voice` where the recording should go, or choose **Insert block → Voice note**.
2. Allow the microphone, the first time.
3. Talk. You can pause, and go on writing meanwhile.
4. Choose **Stop and save**.

![A recording with its text below it, and the recorder with the time and level of the next one](../images/voice-note.webp)

The recording is now a file like any other, with a player in the note. It is saved like your text, so it also works [without a connection](../devices/offline.md).

You can open other notes while you record. The red dot at the top shows that it goes on, and leads back.

> [!TIP]
> If you discard a recording by mistake, choose **Undo** in the message that appears.

## Get the text

With a [voice model](../ai/set-up.md#3-choose-models), the text appears below the recording by itself. It is ordinary text: change it, delete it or undo it.

- **Any language.** The model finds out which one you speak, also when you mix several.
- **Long recordings** go to the provider in parts of about ten minutes, cut where nobody speaks.
- **You don't have to wait.** Write on or open another note. The text still goes below its recording.
- **Without a connection**, the recording waits, and the text follows later.

If something goes wrong, the line below the player says so. Choose **Try again** there. The recording is not touched.

**Transcribe**, below the player, does the same for any other audio file in a note: MP3, M4A, AAC, WAV, OGG or FLAC.

If you removed the recording from its note before the text arrived, open the audio file in the sidebar. The text waits there for you to copy.

## On a phone

Keep Folio open and the phone unlocked. Folio keeps the screen on while it records, because a phone can turn off the microphone of an app that you don't see. If that happens, what was recorded until then is saved in the note.

If recording doesn't work on your phone, record with its own app, such as Voice Memos or Recorder, and save the recording as a file. Then type `/voice` and choose **Choose a recording**, or attach it.

## Is it safe?

Folio stores each second on the device while you talk. If the browser closes or the battery runs out, the recording is in its note the next time you open Folio.

That needs **Keep me signed in**. [On someone else's computer](../devices/offline.md#on-someone-elses-computer), a recording is only in the memory of the tab until you stop it.

## If it doesn't work

| You see | What to do |
| --- | --- |
| **Folio may not use the microphone** | Allow it for this site in the settings of the browser, or of the phone. Then choose **Try again** |
| **No sound came from the microphone** | Close Folio completely and open it again. On an iPhone this can happen after the installed app was in the background |
| **A browser only records on a site with HTTPS** | Open Folio [over HTTPS](../install/server.md) |
| **No sound from the microphone** while you talk | The microphone is muted, or the browser uses another one |
| No text, and no **Transcribe** | Turn on AI, and check **Voice** for a model in **Settings → AI → Manage models** |
| Wrong words, or a language is translated | Try another [voice model](../ai/set-up.md#3-choose-models) |
