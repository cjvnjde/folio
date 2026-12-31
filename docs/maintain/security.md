---
title: Security and privacy
description: Who can see your notes in Folio, how to protect your server and devices, and what to do if a password or token leaks.
---

Folio is for one person. Whoever knows the password can read and change everything. There are no other accounts, and no public links to notes.

## The short list

- Use HTTPS, and a long password that you use nowhere else.
- Let only the proxy reach port 8080.
- Make [backups](back-up.md), and encrypt them.
- Lock the screen of your devices, and encrypt their disks.
- Turn on AI, agents or Git only if you use them.
- Install [updates](../install/update.md).

## Where your data is

| Data | Where it is |
| --- | --- |
| Notes, files and comments | On your server, and on devices where you stay signed in |
| Chats and versions | On your server. Chats also on devices where you stay signed in |
| Changes that are not synced | Only on the device |
| What you send to AI | At [your provider](../ai/privacy.md) |
| A Git copy | At [your Git host](git.md) |

Folio **doesn't encrypt** your notes, neither on the server nor on a device. Whoever runs the server can read them.

Pictures and videos from other websites load from there, so these sites can see that you open them. Attach the file instead for private notes.

## Sign-ins

- You stay signed in for 30 days with **Keep me signed in**, and otherwise until you close the browser.
- After eight wrong passwords in a minute, Folio waits a minute.
- On a device that isn't yours, uncheck the box, use a private window, and sign out from **Settings → Device** at the end.

Signing out removes the notes from the device. A device that is lost or offline keeps its copy, whatever you do on the server.

## Change the password

Stop Folio and give it a new password. This signs out all browsers. The commands are for Bash:

```bash
docker compose stop workspace
read -rsp 'New password: ' pass; echo
printf %s "$pass" | docker compose run --rm --no-deps -T workspace reset-password
unset pass
docker compose start workspace
```

Without Docker, stop the program and use this instead, with your data folder:

```bash
printf %s "$pass" | DATA_DIR=/var/lib/folio ./workspace reset-password
```

> [!NOTE]
> A new `OWNER_PASSWORD_HASH` in the settings changes nothing. It counts only for the very first start.

## If something leaks

| What | Do this |
| --- | --- |
| Your password, or a device with it | [Change the password](#change-the-password) |
| A lost phone or computer | Change the password. The notes on it can still be read, if it isn't locked |
| The key of the AI provider | Delete it there, and set a new one |
| The token of an agent | Remove its grant from `MCP_GRANTS`, and start Folio again |
| The Git token | Delete it at the host, and set a new one |
| A secret inside of a note | Change that secret. The old text stays in versions, backups and Git |

## Content from others

- Notes, web pages and files can have text that tries to give orders to AI. Check what it did after you worked with such content. A [scheduled task](../ai/scheduled-tasks.md) can meet it too, but it writes only to its own note or folder.
- [Interactive HTML](../write/interactive-html.md) runs in a closed frame, without access to your notes. It can still show something false.
- Don't use a Git repository from someone else as your vault.

## Report a problem

Found a hole? Report it [privately on GitHub](https://github.com/cjvnjde/folio/security/advisories/new), not in a public issue.
