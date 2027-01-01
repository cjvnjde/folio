---
title: Work offline
description: Write and edit notes in Folio without a connection, go on where you stopped on another device, and understand how changes from several devices are combined.
---

Folio works without a connection, in the browser and as an app. Your changes go to the server when it is back.

## Get ready

1. Open Folio over HTTPS, and sign in with **Keep me signed in** checked.
2. Wait until **Settings → Device** says **Synced**. All your notes, comments and files are on the device then.
3. Try it before a trip: turn off the network and open a note.

## What works offline

| Works | Needs a connection |
| --- | --- |
| Read, write, create, move and delete notes | Version history |
| Search in notes, links, tags and views | All chats, also earlier ones, and answers to comments |
| Pictures and files, also new ones | Pictures and videos from the web |
| Recording [voice notes](../write/voice-notes.md) | Turning them into text. It follows by itself later |
| Diagrams, canvases, [sheets](../write/sheets.md), equations, [CSV, text and code files](../write/text-files.md) | Clearing the trash, ZIP downloads |
| Writing comments | Signing in |
| | Opening [Office files and e-books](../ai/files.md#office-files-and-e-books) |

## Is my change safe?

If you go offline or sync runs into trouble, a status bar appears at the bottom of the sidebar (click it to try syncing again). **Settings → Device** always shows the current status and **Sync now**:

| Status | It means |
| --- | --- |
| **Saved on device** | Only this browser has the change |
| **Offline · 3 pending** | There is no connection to the server, and only this browser has three changes |
| **Offline** | There is no connection to the server, but it has all your changes |
| **Synced** | The server has it too |

Folio sends waiting changes by itself while it is open. If you close it before, they are sent the next time you open it.

> [!WARNING]
> Until you see **Synced**, the change exists only in this browser. Don't clear its data, and don't remove the app.

## Two devices, one note

You can change the same note on two devices, even offline. Folio looks at what each of them changed and puts both together, also within a sentence. You see no conflict files and no questions. If you renamed a file or folder on one device, links and new files from the other one still find it.

If both changed the same words, the later change wins. The other one stays in the [version history](../organize/version-history.md#when-two-devices-changed-the-same-words).

## Go on with another device

Open Folio on your next device, and it looks as you left it. You see the note that you had open last, at the place where you stopped reading. The open folders, the panels and their sizes, the pinned and recent notes, the place in a PDF, an Office file or an e-book, and your [settings](../reference/settings.md#settings-in-the-app) are the same too.

- **Folio is open on both:** folders, panels and settings follow at once. The open note stays open, and its text moves to the new place only while you don't use this device.
- **Two devices were offline:** the choice that you made last counts.
- **Each device has its own:** messages that you have not sent, notifications and the sign-in. Every visit starts without a panel at the right, except in a note whose [chat you moved there](../ai/chat.md#place-the-chat).
- **Two tabs in one browser:** each has its own folders and panels, but both have the same settings.

A device can also go its own way, for example with larger text: turn off **Settings → Device → Sync view and settings** on it. Your notes still sync. When you turn it on again, the device takes over what the others have.

## On someone else's computer

Uncheck **Keep me signed in**. Folio then keeps your notes only in the memory of that tab. What you change there, such as the theme, counts for your own devices too. Open **Settings → Device**, wait for **Synced**, sign out and close the window.

The copy on a device is **not encrypted**. On your own devices, use a screen lock and disk encryption.

## If something is stuck

- **Sign in to sync:** sign in with the same browser. Your waiting changes are still there.
- **Sync failed** or **Storage full:** choose **Export pending work** first. It downloads everything that was not sent. Then free some space or check the server, and click the sync bar at the bottom of the sidebar (or **Sync now** in **Settings → Device**) to try again. If there is no such button, all your changes are safe, and only the copy for offline use is not complete.
- **Not saved:** the browser could not store your last change. Keep the tab open, and choose **Export pending work**.
- **Needs recovery:** the server refused a change, for example because the note was deleted for good on another device. Choose **Save as new note** to keep your text.

More help is in [Troubleshooting](../maintain/troubleshooting.md).
