---
title: Update
description: Update Folio to a new version without losing notes, and go back if something is wrong.
---

## With Docker Compose

1. Open Folio on each device and wait for **Synced**.
2. [Back up the volume](../maintain/back-up.md).
3. Get the new version and start it:

```bash
git pull
docker compose up -d --build
```

On Dokploy, deploy again. Without Docker, pull, [build](without-docker.md#build) and restart the program.

## In the browser

Folio keeps running with the old version until you reload the page. **Settings → About** shows the version of the app. When the server has a newer one, a dot appears next to **Settings**. Wait for **Synced** and choose **Reload Folio** there.

## Go back

A newer version may change the database so that an older one can't use it. To go back, use the old version **together with the backup** from step 2, [restored into a new volume](../maintain/back-up.md#restore).

## Before you update

- Read the [commits](https://github.com/cjvnjde/folio/commits/main) since your version.
- If you use agents, check their [permissions](../agents/connect.md#permissions). New tools can fall under a permission that you gave earlier.
