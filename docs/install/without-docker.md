---
title: Without Docker
description: Build Folio from source with Go and Node, and run it as a single program on Linux or macOS.
---

Folio is one program with the web app inside. You can build and run it without Docker.

## What you need

- Go 1.27.5 or later and a C compiler, for the database
- Node 26 and npm 12, only to build
- Git, also while Folio runs

## Build

```bash
git clone https://github.com/cjvnjde/folio.git
cd folio
npm ci --prefix web
npm run build --prefix web
go build -tags embed -o workspace ./cmd/workspace
```

## First start

Choose a password of at least 12 characters. In Bash:

```bash
read -rsp 'Choose a password: ' pass; echo
export OWNER_PASSWORD_HASH="$(printf %s "$pass" | ./workspace hash-password)"
unset pass
./workspace
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Your data is in the folder `data`. Later starts don't need the password hash.

## Run it as a service

Folio reads its settings from the environment, not from a `.env` file. With systemd, save this as `/etc/systemd/system/folio.service`:

```ini
[Unit]
Description=Folio
After=network-online.target

[Service]
User=folio
WorkingDirectory=/opt/folio
ExecStart=/opt/folio/workspace
Environment=DATA_DIR=/var/lib/folio
EnvironmentFile=/etc/folio.env
Restart=on-failure
TimeoutStopSec=45

[Install]
WantedBy=multi-user.target
```

Put `APP_ORIGIN`, `OWNER_PASSWORD_HASH` and your other [settings](../reference/settings.md) into `/etc/folio.env`, readable only for root. The user `folio` needs to own `/var/lib/folio`.

For other devices, put [a proxy with HTTPS](server.md#with-nginx-on-the-server) in front.

## Commands

| Command | What it does |
| --- | --- |
| `workspace` | Runs the server |
| `workspace hash-password` | Reads a password and prints its hash |
| `workspace reset-password` | Reads a new password and signs out all browsers. Stop the server first |
| `workspace healthcheck` | Ends without an error if the server is up |
| `workspace mcp-stdio` | Connects [an agent on the same machine](../agents/connect.md#connect-on-the-same-machine) |

Give `reset-password`, `healthcheck` and `mcp-stdio` the same `DATA_DIR` and `LISTEN_ADDR` as the server, and `mcp-stdio` also the same `MCP_SOCKET`, if you set one.
