---
title: Sync with Git
description: Keep a copy of your Folio notes in a private GitHub or other Git repository, or edit them there and sync both ways.
---

Folio records your notes in a Git repository on the server by itself: two minutes after your last change, and at least every 15 minutes while you write. You don't have to set up anything for that.

You can also connect a **private** repository, on GitHub or another host with HTTPS.

| `GIT_MODE` | What happens |
| --- | --- |
| `local` | The record stays on the server. This is the default |
| `backup` | Folio pushes your notes. Changes that you make there are not taken over |
| `two-way` | Folio pushes, and takes over changes from there |

## Connect GitHub

1. Create an **empty private repository**, without a README.
2. Create a [fine-grained token](https://github.com/settings/personal-access-tokens) for **only this repository**, with the permission **Contents: Read and write**.
3. Add this to `.env`, and run `docker compose up -d`:

```dotenv
GIT_MODE=backup
GIT_URL=https://github.com/you/notes.git
GIT_BRANCH=main
GIT_USERNAME=you
GIT_TOKEN=github_pat_...
```

4. Allow the first push. Folio waits for this, so that you can check what it would send.

### Allow the first push

A dot next to **Settings**, at the bottom of the sidebar, tells you that something waits there. Open **Settings** and look at **Git**: it shows the repository and every file that would be sent, also those that you deleted since. If all of that is right, click **Allow the first push**.

![The Git settings with the repository, the files of the first push and a button to allow it](../images/git-first-push.webp)

After that, it goes by itself. If you change `GIT_URL`, `GIT_BRANCH` or `GIT_PIN`, Folio asks again. An [agent](../agents/connect.md#permissions) with the scope `git` can also allow it for you.

## See how it goes

**Settings → Git** shows when the last sync was. Click **Sync now** if you don't want to wait for the next one. Without a repository of your own it shows the last record on the server, and the button is **Record now**.

## What is in the repository

Your notes and files as they are, and a folder `.workspace` with the comments and the IDs of the notes. Keep it: without it, a two-way sync can't tell a moved note from a new one.

Chats, older versions between two records, and your password are not in it.

> [!CAUTION]
> Git keeps everything that was ever pushed, also after you delete it in Folio. Don't write passwords into notes, and keep the repository private.

### What is left out

Folio leaves out files whose names look like keys, passwords, databases or remains of other programs. **Settings → Git** lists them, if there are any. Give a file another name to include it, or keep it only in your [full backup](back-up.md).

| Left out | Names |
| --- | --- |
| Keys and passwords, **also notes** | Everything in a folder named `secrets` or `credentials`. Names that start with `password.`, `secret.`, `secrets.`, `credentials.`, `token.`, `private_key.` or `service-account.`, such as `Password.md`. `id_rsa`, `id_ed25519`, `id_ecdsa`, `authorized_keys` and `known_hosts` |
| Packages of code, **also notes** | Everything in a folder named `node_modules` |
| Files with keys or settings | `.key`, `.pem`, `.p12`, `.pfx`, `.jks`, `.kdbx`, `.env`, and names that start with `session.` |
| Databases | `.db`, `.sqlite` and `.sqlite3`, with the files that belong to them |
| Logs and temporary files | `.log`, `.tmp`, `.temp`, `.bak`, `.cache`, `.swp`, `.swo`, and names that end in `~` or start with `#` |
| Files that programs may have left in a folder named `cache`, `caches`, `chats`, `logs`, `recovery`, `sessions`, `state`, `temp` or `tmp` | Files without any ending, and files with `password`, `secret`, `credential`, `token`, `api key`, `private key` or `id_rsa` in the name. Notes and other files in these folders are included |

Capital letters make no difference. Any other note is in the repository, whatever its folder is called.

Presentations of Keynote end in `.key` too. Attach them as a PDF or in a `.zip` file.

If your notes came with a [`.gitignore`](https://git-scm.com/docs/gitignore), Folio follows it, and lists what it leaves out as well.

> [!IMPORTANT]
> Folio only looks at names. A password in a note with an ordinary name is sent like the rest.

## Work both ways

With `GIT_MODE=two-way`, you can edit notes on GitHub or in a clone. Folio combines changes in the same way as between [two devices](../devices/offline.md#two-devices-one-note). Look at the [version history](../organize/version-history.md) if a change is not what you expected.

Don't run Git commands in the data folder of the server.

## More settings

| Setting | Meaning |
| --- | --- |
| `GIT_IDLE` | How long to wait after the last change, such as `30s` or `1h`. `2m` by default |
| `GIT_INTERVAL` | The longest time between two records, and how often to look for changes there. `15m` by default |
| `GIT_TOKEN_FILE` | The full path of a file with the token, [instead of the token](../install/server.md#keep-secrets-out-of-the-settings) |
| `GIT_CA_FILE` | The full path of a certificate, for a host with a private one |
| `GIT_PIN` | Accepts only this key of the host, as `sha256//…`. Leave it out for GitHub, which changes its keys |

## If it stops

Your notes save as usual, whatever Git does. **Settings → Git** says what is wrong and since when, and the log of the server has it too. Folio tries again by itself, at least every 15 minutes. When it still doesn't work after an hour, the dot next to **Settings** appears again.

| Problem | What to do |
| --- | --- |
| The token has expired | Set a new one and start Folio again |
| Someone changed the repository, and the mode is `backup` | Folio never overwrites it. Make a [full backup](back-up.md), then use `two-way`, or connect an empty repository |
| The repository already had other files | Connect an empty one |
| Someone added a file there that Folio [leaves out](#what-is-left-out) | Remove the commit that added it from the branch, or connect an empty repository |
| Your notes came with a `.git` folder that has hidden files in it, such as `.gitignore` or `.obsidian` | Folio never sends hidden files. Stop it, move `.git` out of the `vault` folder and start it again. It begins a new record |
| `Git index locked`, also after a restart | Folio was cut off while it wrote the record. Stop it, delete `vault/.git/index.lock` and start it again |
| A file is too large | GitHub takes up to 100 MB for each file. Keep `UPLOAD_LIMIT_MIB` below that. A file that is already in the record has to stay out of a new repository |
