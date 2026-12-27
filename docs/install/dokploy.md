---
title: Dokploy
description: Deploy Folio with Dokploy from its Git repository, with a domain, HTTPS and a volume for your notes.
---

[Dokploy](https://dokploy.com) builds Folio from its repository and takes care of the domain and the certificate. Other platforms that run Compose files work in the same way.

## 1. Make a password hash

Run this once on any computer with Docker. The commands are for Bash. On a Mac, type `bash` in the terminal first.

```bash
git clone https://github.com/cjvnjde/folio.git && cd folio
docker build -t folio .
read -rsp 'Choose a password: ' pass; echo
printf %s "$pass" | docker run --rm -i folio hash-password
unset pass
```

It prints one line that starts with `$argon2id$`. Keep it for step 3.

## 2. Create the application

Create a **Compose** service from `https://github.com/cjvnjde/folio.git`, branch `main`, with the Compose path `compose.yaml`.

## 3. Set the environment

```dotenv
APP_ORIGIN=https://notes.example.org
OWNER_PASSWORD_HASH='$argon2id$...'
```

Use your own domain and paste the whole line between the single quotes. The `$` signs belong to it.

## 4. Add the domain

Attach your domain to the service `workspace`, **port 8080**, with HTTPS turned on. Then deploy.

## Things to check

- **One copy only.** Keep the service at one replica, and let the old container stop before the new one starts.
- **The volume.** After the first note, deploy once more and check that the note is still there.
- **Uploads.** If large files fail, raise the size limit of the proxy to 65 MiB or more.

To change a setting later, edit the environment and deploy again.
