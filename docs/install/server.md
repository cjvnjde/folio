---
title: Docker on a server
description: Run Folio on your own server with Docker Compose, a domain and HTTPS, using Caddy, nginx or another reverse proxy.
---

On a server, Folio needs a domain and HTTPS. Browsers allow offline work and installing the app only over HTTPS, and your password is safe on the way.

Folio itself speaks plain HTTP on port 8080. A **reverse proxy** in front of it takes care of the certificate. If you have none yet, use Caddy: it gets the certificate by itself.

## Before you start

- A server with Docker, the Compose plugin and Git.
- A domain, such as `notes.example.org`, that points to the server.
- Ports 80 and 443 open.

## Install

Get Folio and make the password hash as in the first two steps of the [quick start](../start/quick-start.md). Then change `.env` to your domain:

```dotenv
APP_ORIGIN=https://notes.example.org
OWNER_PASSWORD_HASH='$argon2id$...'
```

`APP_ORIGIN` is the exact address in your browser, without a path at the end. Leave out `COMPOSE_FILE` unless a section below needs it.

### With Caddy

Save this as `compose.caddy.yaml`, with your domain in it:

```yaml
services:
  caddy:
    image: caddy:2
    restart: unless-stopped
    command: caddy reverse-proxy --from notes.example.org --to workspace:8080
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - caddy_data:/data
volumes:
  caddy_data:
```

Add it to `.env` and start both:

```dotenv
COMPOSE_FILE=compose.yaml:compose.caddy.yaml
```

```bash
docker compose up -d --build
```

Open your domain and sign in.

### With nginx on the server

Let Folio listen on the server itself, with this line in `.env`:

```dotenv
COMPOSE_FILE=compose.yaml:compose.local.yaml
```

Then add the site to nginx, with your own certificate:

```nginx
server {
  listen 443 ssl;
  http2 on; # before nginx 1.25.1: remove this line and write "listen 443 ssl http2;"
  server_name notes.example.org;
  ssl_certificate     /etc/letsencrypt/live/notes.example.org/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/notes.example.org/privkey.pem;

  client_max_body_size 65m;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
  }
}
```

### With another proxy

Any proxy works if it does this:

- It sends the whole domain to port 8080 of the service `workspace`. Folio can't run in a subfolder such as `example.org/notes`.
- It doesn't collect answers before it passes them on (no buffering), and keeps long connections open. Sync and AI answers arrive piece by piece under `/api/`.
- It allows uploads of `UPLOAD_LIMIT_MIB` plus 1 MiB, which is 65 MiB by default, and gives them up to an hour.
- It passes on the `Origin` header and cookies, and caches nothing under `/api/`.

HTTP/2 or HTTP/3 makes the first visit faster, because the browser fetches many small files. Caddy has both turned on. You don't need compression in the proxy: Folio's files and larger answers are compressed already.

## Check that it works

1. Open the address in a private window. You should see only the sign-in page.
2. Sign in, write a note and wait until the cloud at the bottom of the sidebar says **Synced**.
3. Restart with `docker compose restart` and open the note again.

`https://notes.example.org/healthz` tells a monitoring service whether Folio is up.

## Only one at a time

Never run two Folio servers on the same data. The second one stops with a message. When you use a tool that starts the new version before it stops the old one, turn that off.

## Keep secrets out of the settings

Anyone who can look into the container can read its settings. You can store a secret in a file instead, and give Folio the path of that file. Such a setting ends in `_FILE`, and wins over the one without it. Save this as `compose.secrets.yaml`, and add the name to `COMPOSE_FILE`:

```yaml
services:
  workspace:
    environment:
      AI_API_KEY_FILE: /run/secrets/ai_key
    secrets:
      - ai_key
secrets:
  ai_key:
    file: /root/folio/ai_key
```

The file must be readable for user 10001, which Folio runs as. This works for `OWNER_PASSWORD_HASH_FILE`, `AI_API_KEY_FILE`, `SECRETS_KEY_FILE` and `GIT_TOKEN_FILE`. Compose always wants a value for `OWNER_PASSWORD_HASH`, so write `OWNER_PASSWORD_HASH=from-file` there if you use a file for it.

## Next

- [Install Folio on your phone](../devices/install-as-an-app.md)
- [Set up backups](../maintain/back-up.md)
- [Read about security](../maintain/security.md)
