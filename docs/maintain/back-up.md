---
title: Back up and restore
description: Back up everything in Folio with one Docker command, restore it on a new server, and know what a Git copy leaves out.
---

A full backup is a copy of the **whole data volume**: your notes, files, comments, versions, chats and sign-ins.

| | Full backup | [Git copy](git.md) |
| --- | :---: | :---: |
| Notes, files and comments | ✓ | ✓ |
| Files that look like [keys, databases or logs](git.md#what-is-left-out) | ✓ | – |
| Versions between two syncs | ✓ | – |
| Chats, instructions, memory, your dictionaries, sign-ins, AI models, saved AI providers and MCP servers, the sizes of pictures and what is collapsed | ✓ | – |
| Runs by itself | – | ✓ |
| Restores all of Folio | ✓ | – |

Git is a good addition, but it doesn't replace a backup. It leaves out some files and notes because of their names, such as everything in a folder named `Secrets`. **Settings → Git** lists them.

## Back up

Folio has to stop for a moment, so that all parts fit together. Run this in the folder with `compose.yaml`:

```bash
mkdir -p ~/folio-backups && chmod 700 ~/folio-backups
container=$(docker compose ps -q workspace)
docker compose stop workspace
docker run --rm --volumes-from "$container:ro" -v ~/folio-backups:/backup alpine \
  tar -C /data -cpf "/backup/folio-$(date +%Y-%m-%d).tar" .
docker compose start workspace
```

Without Docker, stop Folio and copy the whole `data` folder, with its hidden files.

- **Copy the backup to another place.** It doesn't help on a disk that fails.
- **Encrypt it.** It has all your notes and sign-ins.
- **Keep several**, such as one for each of the last seven days and one for each month.
- **Save your `.env` (and `SECRETS_KEY_FILE`, if kept outside `/data`) too.** They aren't in the volume, and encrypted Settings providers and MCP servers need that key to decrypt.

> [!WARNING]
> Don't copy the files while Folio runs, and don't copy only the database. The parts wouldn't match.

Changes that a device hasn't sent yet are not in the backup. Wait for **Synced** on your devices first.

## Restore

1. Stop Folio, and put the backup into a **new** volume:

```bash
docker compose stop workspace
docker volume create folio_restored
docker run --rm -v folio_restored:/data -v ~/folio-backups:/backup:ro alpine \
  tar -C /data -xpf /backup/folio-2027-01-31.tar
```

2. Tell Compose to use it. Save this as `compose.restored.yaml`, and add it to `COMPOSE_FILE` in `.env`:

```yaml
volumes:
  workspace_data:
    external: true
    name: folio_restored
```

3. Start the same version of Folio that made the backup: `docker compose up -d`.
4. Sign in, and check a few notes, their pictures and an older version. Keep the old volume until you are sure.

Try this once before you need it.

> [!TIP]
> Restoring brings back the sign-ins of that time. If you restore because someone got access, [change the password](security.md#change-the-password) right after.

## Only a few notes are wrong?

You don't need a backup for that. Use the [version history](../organize/version-history.md) or the [trash](../organize/files-and-search.md#trash).
