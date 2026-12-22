# Checkpoints, replication and disaster recovery

Server saves go to the vault immediately. A Git checkpoint groups **accepted** changes; it isn't an acknowledgement for an offline device. Check each device for pending drafts before migrating. Git has its own status and retry action. Use the file history and **Restore as new version** for a particular revision, attachment or losing edit. Use the full volume procedure below for a failed disk or a server move.

## Local history (default)

Run one writer. Start with a plain `/data/vault` or an existing standalone Git working copy there. Folio inventories it and checkpoints after startup. Without a repository it starts `main`. Otherwise it stays on the current branch, retains previous commits and uses the working files, not the staged versions, as the current notes. Already staged contents stay in the operator's index. Finish any Git operation before starting the app; attach a local branch if `HEAD` is detached. Use a standalone `.git` directory, not a linked worktree, submodule, shallow clone or sparse checkout. Keep repository administration and trusted configuration outside the editable files.

The worker checkpoints automatically after two idle minutes or fifteen minutes of continuous changes, skips unchanged trees and attempts a bounded flush at shutdown. Use the [authenticated Git API](api.md#git-ai-and-tools) for status, immediate checkpoints and first-push approval. Don't run another Git writer, switch branches or restore files over the live vault.

The portable history contains regular Markdown files, assets, `.workspace/manifest.json` (IDs, paths, edit times and empty folders) and `.workspace/threads/*.json` (passage comments, quotes, anchors and messages). **Versioned comments are sent to the remote.** The rest of `/data` does not belong in the repository. Git ignore rules apply. Hidden files other than the portable metadata, operational folders such as `state`, `recovery`, `chats`, `sessions`, `cache`, `logs` and `tmp`, credential/key files, SQLite files and common temporary files are excluded. Don't ignore `.workspace` if you want IDs and comments to survive. When exclusions apply, the tracked manifest can intentionally differ from the complete on-disk manifest.

Filename filters cannot identify a password in a note or a secret with an ordinary attachment name. Keep secrets **outside the vault**, including deployment credentials. Use `.git/info/exclude` for additional local exclusions before import. Don't put private material into Git and then rely on deletion or an ignore rule: all reachable commits, including old or deleted files, are part of a branch push. Existing commits are never rewritten. Replication rejects unsupported paths and unsafe trees instead of trying to sanitize somebody else's history.

## Settings

Pass these environment variables into the workspace service and redeploy. `GIT_MODE=local` never contacts a remote, even if the repository has an `origin`. No user- or system-wide Git settings need to change.

| Variable | Value |
| --- | --- |
| `GIT_IDLE` | Positive Go duration, default `2m`, since the last write. |
| `GIT_INTERVAL` | Positive duration, default `15m`, maximum grouping window and quiet remote polling/retry interval. |
| `GIT_MODE` | `local`, `backup` (push only) or `two-way` (integrate before pushing). |
| `GIT_URL` | Direct HTTPS clone URL of a **private** Git repository. No embedded username, password, query token, redirects, SSH, local paths or external helpers. |
| `GIT_BRANCH` | Remote branch name, e.g. `main`. Defaults to the current local branch. Does not change the local branch. |
| `GIT_PIN` | Optional extra check: `sha256//` followed by the base64 SHA-256 digest of the TLS leaf certificate's DER SubjectPublicKeyInfo. CA and hostname verification always apply, with or without it. Leave it empty for hosts such as GitHub that change their keys without notice: sync stops when the key changes. |
| `GIT_CA_FILE` | Optional absolute path to a mounted private CA bundle instead of the system CA store. |
| `GIT_USERNAME` | HTTPS Basic username, default `git`. Check your provider's token authentication convention. |
| `GIT_TOKEN` | Repository read/write token, limited to this one repository. Omit for an endpoint not requiring Basic authentication. |
| `GIT_TOKEN_FILE` | Absolute path to a read-only mounted secret containing the token, e.g. `/run/secrets/git_token`. Not a token value. Overrides `GIT_TOKEN` and keeps the token out of the container environment. |

For example, set these in the deployment environment (`.env` or the environment settings in Dokploy). `compose.yaml` passes them to the service:

```sh
GIT_MODE=backup
GIT_URL=https://github.com/owner/private-notes.git
GIT_BRANCH=main
GIT_USERNAME=owner
GIT_TOKEN=github_pat_...
```

On GitHub, use a fine-grained token with access to only this repository and the **Contents: Read and write** permission. Anyone who can inspect the container or the deployment settings can read `GIT_TOKEN`. To avoid that, mount the token as a Compose or platform secret readable by the application user and set `GIT_TOKEN_FILE` instead.

The first push waits for approval. After redeploying, review and confirm it as described in [Replication and failures](#replication-and-failures).

To pin the key of a host you administer, start from a certificate obtained and verified through a trusted channel and compute the pin on an administration machine:

```sh
printf 'sha256//'
openssl x509 -in verified-leaf.pem -pubkey -noout |
  openssl pkey -pubin -outform DER |
  openssl dgst -sha256 -binary | openssl base64 -A
printf '\n'
```

Verify key rotations with the administrator before changing the pin. Don't turn off TLS checks. Keep secret files, CA bundles and the deployment configuration out of Git and back them up separately.

## Replication and failures

Start with a new empty private repository or a branch sharing history. Check the configured host and branch. Review the path preview (including historical names) and inspect any pre-existing history locally before confirming the first push. The confirmation is for the local branch, target URL, branch and pin. If the checkpoint changes before confirmation, review the updated preview. Only the selected branch is pushed, not all refs or tags.

- **Backup** accepts a fast-forward only. Divergence pauses replication, not local checkpoints or editing. To integrate intentionally, take a full backup, set `GIT_MODE=two-way`, redeploy and retry. Alternatively choose an empty private destination. No force-push is used.
- **Two-way** treats the remote as an authorized source of edits. It compares with the common ancestor, validates incoming entries and applies changes through the vault. Portable edit times are preferred; foreign timestamps are estimates. Keep `.workspace` together with the documents. A foreign editor that renames and changes a file without updating the manifest can lose the ID association. Review file history for alternatives. A merge checkpoint preserves both parents, followed by a normal push. If another writer advances the branch during push the worker fetches again. No live `pull`, checkout, hook execution, symlinks, submodule installation or remote configuration is needed.
- **Rejected remote**: check the status and last successful replication. For unrelated histories choose a related branch or a new empty repository. For unsafe files, have the remote owner remove unsupported changes or select a clean destination; don't bypass checks. Split large imports: notes are limited to 4 MiB, other blobs to 256 MiB, each portable metadata file to 32 MiB and a candidate set to 1 GiB. Ensure space for the Git object store, temporary files and recovery history.
- **Large uploads**: a sync may run for up to an hour, and a transfer ends sooner if nothing moves for two minutes. An interrupted push starts again on the next attempt, at most `GIT_INTERVAL` later. Checkpoints wait until the running sync ends; notes keep saving meanwhile. Hosts can set their own limits: GitHub rejects files over 100 MB, and since checkpoints are never rewritten, later pushes fail too. Keep `UPLOAD_LIMIT_MIB` below the host's limit.
- **Connectivity or permissions**: check network, direct HTTPS URL, certificate chain, any pin, the token and repository permissions. Rotate an expired secret and retry. On storage errors free space elsewhere or grow the volume. Do not delete recovery blobs, SQLite journals or Git locks to make space. If a lock remains after a crash, stop the app and verify the repository offline before taking administrative action.

## Full backup and restore

A Git mirror is **not** a full backup. Back up the entire mounted `/data` filesystem, including dotfiles, `vault/.git`, `state` (SQLite database, any WAL/journal files, sessions, authorization and private chats) and `recovery` (operation history, competing versions, tombstones, assets and pending recovery). Keep encrypted, access-controlled, off-host generations with an explicit retention policy. Keep multiple daily, weekly and monthly generations appropriate to your recovery objectives. Never prune live revisions or recovery blobs based on Git age. Offline drafts still on a browser are not in any server snapshot.

Use a **stopped container** as below, or a storage system that takes one atomic, crash-consistent snapshot of the entire mounted filesystem, including SQLite and its sidecars, then copy from that immutable snapshot. Never archive a changing live directory, copy just `app.sqlite`, or combine a database and files from different times. Store the archive on a separate protected filesystem. These examples assume the Compose service `workspace` and the `/data` mount. Run on the Docker host from the Compose project:

```sh
set -eu
umask 077
: "${BACKUP_DIR:?set an absolute backup path outside the repository and data volume}"
mkdir -p "$BACKUP_DIR"
container=$(docker compose ps -q workspace)
test -n "$container"
docker compose stop -t 45 workspace
archive="workspace-$(date -u +%Y%m%dT%H%M%SZ).tar"
docker run --rm --volumes-from "$container:ro" \
  -v "$BACKUP_DIR:/backup" alpine:3.22 tar -C /data -cpf "/backup/$archive" .
docker compose start workspace
(cd "$BACKUP_DIR" && sha256sum "$archive" > "$archive.sha256")
```

If the archive command fails, the service stays stopped. Resolve the error, discard the incomplete archive and restart the service before retrying. Docker can create a root-owned archive; use a private destination and an administrator account able to read it for verification.

Keep the matching app version and deployment settings separately. Test restoration regularly on an isolated host without public traffic, outgoing services or a second writer. Verify the checksum against a trusted copy. Restore into a **new, empty volume**, not on top of the running workspace. Example with `BACKUP_DIR` set to the protected directory and `archive` to the selected backup file name:

```sh
set -eu
(cd "$BACKUP_DIR" && sha256sum -c "$archive.sha256")
docker compose stop -t 45 workspace
docker volume create workspace_restored
docker run --rm -v workspace_restored:/restore -v "$BACKUP_DIR:/backup:ro" \
  alpine:3.22 sh -ec 'test -z "$(ls -A /restore)"; tar -C /restore -xpf "/backup/$1"' sh "$archive"
```

Point the Compose `workspace_data` volume at `external: true` and `name: workspace_restored` while keeping the container mount `/data`. Preserve numeric ownership and permissions, start the matching application version in **local** mode and check readiness, sign-in, file contents, IDs, attachments, comments and older revisions. Verify database integrity on a disposable offline restore using SQLite `PRAGMA integrity_check;`. Restoring old state can revive old sessions and credentials; rotate/revoke them as appropriate before reopening traffic. Keep the original volume until validation is complete. Check the remote branch before enabling replication again.

**Git-only fallback:** with the service stopped and on a new empty volume, place a trusted, inspected working copy in `/data/vault` with `.workspace` intact and correct ownership. Do not check out untrusted sources into the server. Start with `GIT_MODE=local` and bootstrap a new owner. Portable IDs, empty folders and comments can be reconstructed from the manifest and thread files; missing IDs are assigned on import. Git alone cannot restore excluded files, browser drafts, private chats, sessions, device state, operation receipts, revisions between checkpoints, recovery alternatives or uncommitted changes. Do not combine a Git-only restore with stale SQLite state.
