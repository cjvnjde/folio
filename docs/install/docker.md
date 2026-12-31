---
title: Docker on your computer
description: Run Folio locally with Docker Compose, change its port, and find out where your notes are stored.
---

The [quick start](../start/quick-start.md) has the commands to install Folio with Docker Compose. This page explains what they set up.

## The Compose files

| File | What it does |
| --- | --- |
| [compose.yaml](../../compose.yaml) | Builds and runs Folio, and keeps your data in the volume `workspace_data`. It opens no port. |
| [compose.local.yaml](../../compose.local.yaml) | Opens port 8080 for this computer only. |
| [compose.sandbox.yaml](../../compose.sandbox.yaml) | Optional offline Python sandbox for verified calculations, statistics, data analysis and plots. |

The line `COMPOSE_FILE=compose.yaml:compose.local.yaml` in `.env` uses both, so that you don't have to name them in each command. On Windows without WSL, write `;` instead of `:` between them.

## Use another port

Change the port in two places. For port 9000, `compose.local.yaml` gets:

```yaml
services:
  workspace:
    ports:
      - "127.0.0.1:9000:8080"
```

And `.env` gets the same port in the address:

```dotenv
APP_ORIGIN=http://127.0.0.1:9000
```

The last number in `ports` stays 8080. It is the port inside of the container.

## Where are my notes?

In the Docker volume, at `/data/vault` in the container. To copy them out as plain files:

```bash
docker compose cp workspace:/data/vault ./my-notes
```

The volume also has the database with your version history and chats. A [full backup](../maintain/back-up.md) covers all of it.

> [!IMPORTANT]
> The name of the volume starts with the name of the folder that you run Compose in. If you rename that folder, Folio starts empty with a new volume. Rename it back, or set `COMPOSE_PROJECT_NAME` in `.env` to the old name, and your notes are there again.

## Python sandbox for data analysis

To let the assistant run verified Python calculations, statistical tests and data plots, include [compose.sandbox.yaml](../../compose.sandbox.yaml) in `COMPOSE_FILE` in `.env`:

```dotenv
COMPOSE_FILE=compose.yaml:compose.local.yaml:compose.sandbox.yaml
```

Then rebuild and start Compose:

```bash
docker compose up -d --build
```

The sandbox container runs without any network access (`network_mode: none`), with a read-only filesystem, strict memory and CPU limits, and no direct access to your notes. Folio passes only the files a calculation explicitly asks for, and shows every executed script and its output under **Worked for …** in the chat.

## Every setting in one file

[.env.example](../../.env.example) lists the settings of Folio for `.env`. [All settings](../reference/settings.md) explains them.
