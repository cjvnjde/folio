# Installation, deployment and troubleshooting

Folio runs as one writer. Start with **local Git only**, no AI and no MCP. Enable each integration after the base workspace passes the [smoke checks](#verify-a-deployment). For a native build without Docker see [Run locally](../README.md#run-locally).

## Docker on a local machine

Use Docker with the Compose plugin and Bash. Run commands from the repository root. On first setup, create a private environment file and generate the bootstrap hash:

```bash
umask 077
cp -n .env.example .env
docker build -t folio .
read -rsp 'Owner passphrase (12–1024 bytes): ' pass; echo
printf '%s' "$pass" | docker run --rm -i folio hash-password
unset pass
```

Paste the **entire output line** between the single quotes in `OWNER_PASSWORD_HASH=''` in `.env`. The `$` characters are part of the hash. Do not double them inside single-quoted `.env` values. `docker compose config` can print escaped dollar signs and other secrets; use `config --quiet` for validation. Do not commit `.env` or paste rendered configuration into logs. The binary reads environment variables, not `.env` itself.

```bash
docker compose -f compose.yaml -f compose.local.yaml config --quiet
docker compose -f compose.yaml -f compose.local.yaml up --build -d
docker compose ps
```

Open `http://127.0.0.1:8080`. Only [compose.local.yaml](../compose.local.yaml) publishes the loopback port. Use the same two `-f` flags for later local `up` commands. To use a different host port, change both the local port mapping and `APP_ORIGIN`, not the port inside the container. The browser must use the exact configured host: `localhost` and `127.0.0.1` are different origins.

**Persistence:** [compose.yaml](../compose.yaml) mounts `workspace_data` at `/data`. The actual Docker volume name normally includes the Compose project name. Keep that project name stable, or explicitly map the existing volume. Never use `down -v` during an upgrade. A blank vault after redeployment often means the wrong volume, not missing notes.

## Dokploy and reverse proxies

1. Deploy this repository as a Compose application using `compose.yaml` from the repository root. Set the environment in Dokploy rather than committing a production `.env`. Supply `APP_ORIGIN=https://notes.example.org` (replace the host) and the bootstrap hash or mounted file described below.
2. Attach the HTTPS domain to service `workspace`, **internal port 8080**. Terminate TLS at the proxy. Keep the internal HTTP port private. Serve the app at the origin root, not a subpath. Preserve `Origin`, cookies, query strings and range requests. The server uses `APP_ORIGIN` rather than trusting forwarded headers.
3. Disable response buffering and shared caching on `/api/`, especially `/api/events` and `/api/ai/runs/{id}/events`. Allow long-lived streams. Permit request bodies large enough for the upload limit **plus 1 MiB** of multipart overhead and for sync requests up to 32 MiB. With the default upload limit, use at least 65 MiB. The Go server gives an attachment upload up to an hour to arrive and any other request two minutes. Set the proxy's own time limits no shorter.
4. Keep the named volume and **exactly one replica**. Use stop-before-start deployment; do not let blue/green replicas write the same data. Allow the configured 45-second stop grace period. `GET /healthz` is the public readiness probe.
5. After first login, verify the volume with a note and an attachment, then restart once and reopen the same note URL. Check `GET /api/git/status` independently of sync.

### Mounted secrets

Folio reads a file path **inside** the container. Merely setting a `*_FILE` variable does not mount the file. Mount secrets read-only, outside `/data/vault`, and ensure UID 10001 can read them. For example, use this optional Compose override for the owner hash:

```yaml
services:
  workspace:
    environment:
      OWNER_PASSWORD_HASH_FILE: /run/secrets/folio_owner_hash
    secrets:
      - folio_owner_hash
secrets:
  folio_owner_hash:
    file: ${FOLIO_OWNER_HASH_PATH:?set a private host file path}
```

The secret file contains the raw hash, without quotes. Set `OWNER_PASSWORD_HASH=from-file` to satisfy the base Compose interpolation check and set `FOLIO_OWNER_HASH_PATH` to the private host file. Use the override alongside the base Compose file. File-backed Compose secrets can preserve host ownership and mode; a host-only `0600` file owned by a different UID may not be readable in the container. Do not make secrets world-readable to work around ownership.

## Configuration reference

| Setting | Native default | Image / Compose and constraints |
| --- | --- | --- |
| `APP_ORIGIN` | `http://127.0.0.1:8080` | Required in Compose. Exact HTTPS origin including non-default port; HTTP is permitted only for loopback. No path, user info, query or fragment. Write an international domain name in its `xn--` form. |
| `DATA_DIR` | `data` relative to the working directory | `/data` in the image and Compose. Back up this entire directory. |
| `LISTEN_ADDR` | `127.0.0.1:8080` | `0.0.0.0:8080` in the image and Compose. The healthcheck connects to `127.0.0.1` on this port. |
| `OWNER_PASSWORD_HASH` | None | Argon2id hash required to initialize a new owner. Compose checks presence on every invocation, even after initialization. |
| `OWNER_PASSWORD_HASH_FILE` | Unset | Takes precedence on first bootstrap. Replacing the file later does **not** rotate the stored password. |
| `VAULT_NAME` | `Folio` | Display name, not a filesystem path or account identifier. |
| `THEME` | `system` | `system`, `light` or `dark`. The browser can override this in **Settings → Appearance**. |
| `TZ` | The system's time zone | `UTC` in the image and Compose. A name such as `Europe/Berlin`. [Agents](mcp.md#templates) that fill in a template without sending a time get the date and time of this zone. |
| `VIM_MODE` | `false` | Set `true` for Vim keys in note bodies. Restart the server and reload the app. |
| `ATTACHMENT_FOLDER` | Empty | Vault-relative directory for new attachments. Empty uses `assets/` beside the note. |
| `UPLOAD_LIMIT_MIB` | `64` | Integer 1–512, per file. Uploads are read into memory; account for concurrent requests. Markdown has its own 4 MiB limit. |

Use [.env.example](../.env.example) as the configuration inventory. These optional settings have their own guides:

| Integration | Variables |
| --- | --- |
| [AI](ai.md) | `AI_BASE_URL`, `AI_API_KEY` or `AI_API_KEY_FILE`, `AI_MAX_CALLS`, `AI_MAX_OUTPUT_BYTES`, optional [web search](ai.md#web-access) through `AI_SEARCH_API_KEY` or `AI_SEARCH_URL`, also for agents with the `web` scope |
| [MCP](mcp.md) | `MCP_GRANTS`, `MCP_ISSUER`, `MCP_CLIENT_ID`, `MCP_CLIENT_SECRET`; optional `MCP_SOCKET` override on both ends and `MCP_TOKEN` on the stdio client only. Set `MCP_UPLOAD_DIR` on that client to opt into local file import. Add any socket override and mount to your deployment explicitly. |
| [Git](git.md) | `GIT_IDLE`, `GIT_INTERVAL`, `GIT_MODE`, `GIT_URL`, `GIT_BRANCH`, `GIT_USERNAME`, `GIT_TOKEN` or `GIT_TOKEN_FILE`, optional `GIT_PIN` and `GIT_CA_FILE` |

Restart or recreate the process after changing environment variables. Compose `restart` alone does not load changed environment variables; use `up -d` with the same file set. Do not enable OAuth MCP subjects unless issuer discovery and introspection are ready: invalid grants or failed discovery can prevent startup.

**AI setup and upgrades:** Model choices no longer come from the environment. Set the API root (usually ending in `/v1`) and key, then sign in and open **Settings → AI → Manage models**. The server needs access to the provider’s authenticated `GET /models`. Enable chat and image models, select thinking levels for each chat model, choose defaults and click **Save models**. The choices apply across the workspace without a restart. A new provider URL starts with no models enabled.

## Import an existing vault

Start from a **copy**. Make a full backup before modifying an existing installation. For a new native installation, stop the server and place the contents of the vault directly under `$DATA_DIR/vault/`. For a new Docker volume, one option is a one-off container before first startup:

```bash
# IMPORT_DIR is an absolute path to a trusted, readable copy of the notes.
docker compose run --rm --no-deps -v "${IMPORT_DIR:?set IMPORT_DIR}:/import:ro" \
  --entrypoint sh workspace -ec 'test ! -e /data/state/app.sqlite; mkdir -p /data/vault; test -z "$(ls -A /data/vault)"; cp -R /import/. /data/vault/'
```

This refuses an initialized database or nonempty vault. Inspect hidden metadata, permissions and any existing `.git` directory first. Never import an untrusted Git working copy. For a bind mount, create the data directory with ownership allowing UID/GID 10001 to create, rename, sync and remove entries. The filesystem must support SQLite WAL, file locking, atomic rename and hard links. Prefer a local persistent filesystem.

- Notes use `.md` (case insensitive), valid UTF-8 without NUL, at most 4 MiB. Other visible regular files are attachments. Oversized or invalid Markdown stays on disk outside the index. Symlinks and special files are not imported.
- Paths are vault-relative and slash-separated. Avoid dot-prefixed components, backslashes, colons, control characters, encoded separators, leading/trailing whitespace and names over 255 bytes per component or 4095 bytes total. A hidden Obsidian configuration directory is not imported as notes.
- With fresh state, a valid `.workspace/manifest.json` can restore IDs and empty folders. Keep `.workspace/threads/` with it. Without metadata Folio assigns IDs. Do not pair another vault's SQLite database with imported files. For a replacement server, use [full backup and restore](git.md#full-backup-and-restore) instead.

## Reset access

Changing bootstrap settings does not affect an existing owner. To reset a forgotten password, stop the writer, use the same data volume and pipe a new password to the admin command. This revokes **all browser sessions**, not MCP grants or offline caches.

```bash
docker compose stop workspace
read -rsp 'New owner passphrase: ' pass; echo
printf '%s' "$pass" | docker compose run --rm --no-deps -T workspace reset-password
unset pass
docker compose start workspace
```

For a native installation, stop the process and substitute `DATA_DIR=/absolute/path/to/data ./workspace reset-password` for the Compose command after the pipe. Store the new password securely. To invalidate sessions without changing the password, use authenticated `DELETE /api/session?all=1`. Handle a lost trusted device as a possible data disclosure; see [Security](security.md).

## Verify a deployment

- **Process:** `docker compose exec -T workspace /app/workspace healthcheck` should exit 0. For native use `./workspace healthcheck` with the server's `LISTEN_ADDR`. A healthy process does not imply that Git, the model or remote identity provider works.
- **Privacy:** in a fresh private browser window the domain must show sign-in, and an unauthenticated `GET /api/tree` must return 401. Do not use a trusted profile to check this.
- **Save:** sign in, create a disposable note, toggle Source, change a line and wait for **Synced** in the sidebar cloud tooltip. Reload, open the same URL in a second profile and compare. Rename it and check the previous URL. Confirm **Version history** shows both edits.
- **Offline:** on a trusted test profile, download the vault, let the production service worker install, then disconnect, edit and reload. Reconnect, wait for **Synced** and verify from the second profile. Never simulate failure with your only copy of real work.
- **Optional services:** inspect [Git status](api.md#git-ai-and-tools). Test AI with synthetic text, including an edit to one selection and undo. For MCP, verify an allowed read and a denied off-scope request before granting writes.

## Upgrades and incident response

Before upgrading, sync all devices, export pending work that cannot sync, stop the writer and take a [full backup](git.md#full-backup-and-restore). Keep the image version, deployment variables and secrets separately. Replace the image without changing the volume, start one writer and repeat the smoke checks. If rollback is necessary, restore a matching snapshot into an empty volume.

**Settings** shows the web version and UTC build time. To display a public release identifier instead of the timestamp, pass a unique value such as `--build-arg FOLIO_BUILD_ID=abc1234` to `docker build`, or set `FOLIO_BUILD_ID` when running the web build. This value is public in `/version.json`.

Open tabs keep running while the new service worker installs. If **Settings** shows a different **Deployed** version, finish syncing and choose **Reload Folio**. A normal refresh loads the deployed HTML online and falls back to the installed app offline. Browsers upgrading from the old cache-first worker may need one extra refresh. Leave site data intact to protect offline drafts.

| Symptom | First actions |
| --- | --- |
| `invalid owner hash` or login fails after provisioning | Check literal `$` preservation, secret mount readability and password length. On an existing volume use `reset-password`, not a new bootstrap hash. |
| `Origin mismatch`, 403 or repeated sign-in | Compare the browser origin, scheme and port with `APP_ORIGIN`. Preserve `Origin`, use HTTPS in production, and do not mix loopback hostnames. Wait a minute after throttling. |
| Site opens but a direct note URL fails | Proxy `/n/` to the same Go service. Verify the note still exists in this vault: the code at the end of the URL identifies it, not the name. Look in Trash before creating a replacement. |
| The server stops with `another Folio process uses …` | Two servers have the same volume. Stop the other one, and let a deployment end the old container before it starts the new one. A new server waits ten seconds for the old one. |
| New empty vault after restart | Stop writing. Verify the Compose project, volume name, mount and permissions. Locate the original volume before taking recovery actions. |
| `Storage full`, pending edits, or expired session | Keep the tab and profile. Export pending work first. Correct quota or server space, then sign back into the same vault and sync. Do not clear site data as a first step. |
| An external file does not appear | Check path, extension, encoding, size and permissions. Allow the next full scan (45 seconds). Do not edit `.workspace` by hand. |
| Upload fails or returns 413 | Check the proxy's size and time limits, the upload size, the independent Markdown limit and free space on the data and temporary filesystems. |
| Stale pages or AI only answers at the end | Inspect SSE responses in the browser, proxy buffering, idle timeouts and cache configuration. Verify the provider supports the configured API path. |
| Git warning while the cloud tooltip says **Synced** | Server save and remote backup are different. Inspect `GET /api/git/status` and [replication failures](git.md#replication-and-failures). Do not force-push or pull into the live vault. |
| Startup fails after enabling MCP | Validate JSON grants, issuer discovery, HTTPS introspection and socket ownership. Remove the optional configuration to restore ordinary editing while investigating. |

If storage fails, preserve the **entire** volume, including SQLite sidecars, recovery blobs and any journal. Free space outside it or expand it. Never remove blobs, reset Git or delete the database to clear a warning. Capture error class, HTTP status and time; redact cookies, prompts, note bodies, private paths and credentials before sharing diagnostics.
