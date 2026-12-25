---
title: Quick start
description: Run Folio on your computer with Docker Compose and write your first note in a few minutes.
---

This runs Folio on your own computer, at an address that only this computer can open. You need [Docker](https://docs.docker.com/get-started/get-docker/) with Compose, and Git.

> [!NOTE]
> The commands are for Bash. On a Mac, type `bash` in the terminal first. On Windows, use WSL.

## 1. Get Folio

```bash
git clone https://github.com/cjvnjde/folio.git
cd folio
docker build -t folio .
```

The first build takes a few minutes.

## 2. Choose a password

This asks for a password of at least 12 characters and writes the settings to a file named `.env`. Only a hash of the password is stored, not the password itself.

```bash
umask 077
read -rsp 'Choose a password: ' pass; echo
hash=$(printf %s "$pass" | docker run --rm -i folio hash-password)
cat > .env <<END
COMPOSE_FILE=compose.yaml:compose.local.yaml
APP_ORIGIN=http://127.0.0.1:8080
OWNER_PASSWORD_HASH='$hash'
END
unset pass hash
```

## 3. Start it

```bash
docker compose up -d --build
```

Open **[http://127.0.0.1:8080](http://127.0.0.1:8080)** and sign in with your password. Use exactly this address: `localhost` counts as a different one and is refused.

![The sign-in page with a password field](../images/sign-in.webp)

## 4. Write something

Choose the **+** above your files, type a title and press <kbd>Enter</kbd>. Then type `/` to see what a note can hold. [Your first note](../write/first-note.md) shows you around.

## What next?

- Use it on your phone and other computers: put it on [a server](../install/server.md).
- Add AI, agents, Git or backups: [choose your setup](choose-your-setup.md).
- Stop it with `docker compose stop`, and start it again with `docker compose up -d`. Your notes stay in a Docker volume.

> [!WARNING]
> Never run `docker compose down -v`. The `-v` deletes the volume with your notes.
