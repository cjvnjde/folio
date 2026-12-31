---
title: Troubleshooting
description: Fix sign-in errors, missing notes, failed uploads, stuck syncs and other problems with Folio.
---

> [!IMPORTANT]
> If notes seem to be missing, don't clear the data of your browser, and don't delete volumes. Your notes are almost always still there.

The log of the server often names the reason:

```bash
docker compose logs --tail 50 workspace
```

## Start and sign-in

| Problem | What to do |
| --- | --- |
| `invalid owner hash` | The hash in `.env` is not complete. Put the whole line between single quotes, with all `$` signs |
| `Origin mismatch`, or the sign-in page comes back | Open exactly the address in `APP_ORIGIN`, with the same `https://` and port. `localhost` and `127.0.0.1` are not the same |
| The password is refused | After several tries, wait a minute. Then [change the password](security.md#change-the-password). A new hash in `.env` doesn't do that |
| `another Folio process uses …` | Two servers use the same data. Stop one of them |
| `a newer version of Folio has used this data` | Folio went back to an older version. [Update it](../install/update.md) again, or go back [together with a backup](../install/update.md#go-back) |
| It stops after a change in `.env` | The last line of the log names the setting that is wrong. Correct it, or remove it |
| A new setting has no effect | Use `docker compose up -d`. `restart` keeps the old settings |

## Notes are missing

| Problem | What to do |
| --- | --- |
| Folio is empty after an update | It uses another volume. `docker volume ls` shows all. [This is why](../install/docker.md#where-are-my-notes) |
| A file that I copied to the server doesn't show up | Wait a minute. Then check its name: it can't have a colon or a backslash, or start with a dot. A note also has to be UTF-8, and at most 4 MiB |
| A picture is gone | Look in the trash: [files that no note mentions](../organize/files-and-search.md#files-that-no-note-mentions) go there once a day. After 30 days, look in a [backup](back-up.md) |
| A note is gone | Look in the trash, then in a [backup](back-up.md) |

## Sync and uploads

| Problem | What to do |
| --- | --- |
| **Needs recovery**, and the file on the server `is not UTF-8 text of at most 4 MiB` | Another program saved something in the note that Folio can't read. Folio keeps your changes and the last version of the note. Repair the file on the server, and both are combined |
| **Sync failed** | Click the sync bar at the bottom of the sidebar (or **Sync now** in **Settings → Device**) to try again. Check that you are signed in, and that the server has free space |
| **Storage full** | Choose **Export pending work** first, if the button is there. Then free some space on the device |
| Uploads fail, or error 413 | Raise the size and time limits of [your proxy](../install/server.md#with-another-proxy) |
| Other devices get changes late | Turn off buffering in the proxy |
| The app doesn't work offline | It needs HTTPS and **Keep me signed in**. Wait for **Synced** once |

## AI

See [If it doesn't work](../ai/set-up.md#if-it-doesnt-work).

## Get help

Open an [issue on GitHub](https://github.com/cjvnjde/folio/issues) with the version from **Settings → About**, what you did, and the lines from the log. Leave out passwords, keys, tokens and private notes.
