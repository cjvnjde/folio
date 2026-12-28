---
title: Work offline
description: Write and edit notes in Folio without a connection, and understand how changes from several devices are combined.
---

Folio works without a connection, in the browser and as an app. Your changes go to the server when it is back.

## Get ready

1. Open Folio over HTTPS, and sign in with **Keep me signed in** checked.
2. Wait until the cloud at the bottom of the sidebar says **Synced**. All your notes, comments and files are on the device then.
3. Try it before a trip: turn off the network and open a note.

## What works offline

| Works | Needs a connection |
| --- | --- |
| Read, write, create, move and delete notes | Version history |
| Search in notes, links, tags and views | All chats, also earlier ones, and answers to comments |
| Pictures and files, also new ones | Pictures and videos from the web |
| Recording [voice notes](../write/voice-notes.md) | Turning them into text. It follows by itself later |
| Diagrams, canvases, equations, [CSV, text and code files](../write/text-files.md) | Clearing the trash, ZIP downloads |
| Writing comments | Signing in |

## Is my change safe?

| Beside the cloud, or with the mouse on it | It means |
| --- | --- |
| **Saved on device** | Only this browser has the change |
| **Offline · 3 pending** | There is no connection to the server, and only this browser has three changes |
| **Offline** | There is no connection to the server, but it has all your changes |
| **Synced** | The server has it too |

The cloud shows how many changes are waiting. Folio sends them by itself while it is open. If you close it before, they are sent the next time you open it.

> [!WARNING]
> Until you see **Synced**, the change exists only in this browser. Don't clear its data, and don't remove the app.

## Two devices, one note

You can change the same note on two devices, even offline. Folio looks at what each of them changed and puts both together, also within a sentence. You see no conflict files and no questions.

If both changed the same words, the later change wins. The other one stays in the [version history](../organize/version-history.md#when-two-devices-changed-the-same-words).

## On someone else's computer

Uncheck **Keep me signed in**. Folio then keeps your notes only in the memory of that tab. Wait for **Synced**, sign out and close the window.

The copy on a device is **not encrypted**. On your own devices, use a screen lock and disk encryption.

## If something is stuck

- **Sign in to sync:** sign in with the same browser. Your waiting changes are still there.
- **Sync failed** or **Storage full:** choose **Export pending work** first. It downloads everything that was not sent. Then free some space or check the server, and click the cloud to try again. If there is no such button, all your changes are safe, and only the copy for offline use is not complete.
- **Not saved:** the browser could not store your last change. Keep the tab open, and choose **Export pending work**.
- **Needs recovery:** the server refused a change, for example because the note was deleted for good on another device. Choose **Save as new note** to keep your text.

More help is in [Troubleshooting](../maintain/troubleshooting.md).
