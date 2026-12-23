# Connecting agents to Folio

Prefer MCP for live changes. The workspace process checks revisions and on-disk changes before committing through the same file service as the editor. A direct filesystem writer cannot participate in those checks and can race another writer. The stdio command is a client, not a second vault process.

Without `MCP_GRANTS`, there is no listener for local clients and the public MCP endpoints return 404. `MCP_GRANTS` is a JSON array of grants. Each must specify either a `tokenSha256` or an OAuth `subject`, a nonempty `scopes` array, and optionally one vault-relative `folder`. A token grant works on the private socket; add `"remote": true` to also accept it at the public HTTPS endpoint. Use distinct credentials per agent. Restart the server to change grants. Do not grant the agent access to the workspace data volume, server environment, browser cookie or Docker daemon.

## Local stdio

Generate a random bearer token in a private shell (keep it in your client's secret store). Only the **hash** goes into the workspace server's environment. For a read-only client restricted to `Notes`:

```sh
export MCP_TOKEN="$(openssl rand -hex 32)"
hash=$(printf %s "$MCP_TOKEN" | sha256sum | cut -d' ' -f1)
printf "MCP_GRANTS='[{\"tokenSha256\":\"%s\",\"scopes\":[\"read\"],\"folder\":\"Notes\"}]'\n" "$hash"
```

Copy the printed line into the server's Compose `.env` and recreate the service. For a native server, export the variable in its launch environment and restart it. In an environment UI that accepts raw values, supply the JSON without the surrounding single quotes. Only the client needs `MCP_TOKEN`.

Run `workspace mcp-stdio` as an MCP stdio server with `MCP_TOKEN` set to the original secret. It forwards tool calls over authenticated Streamable HTTP on a private Unix socket, never over the public endpoint. The default is `$DATA_DIR/state/mcp.sock` (`DATA_DIR` defaults to `data` relative to the working directory natively and `/data` in the image). Set `MCP_SOCKET` on both sides to override it; use a private, existing directory. The socket is mode 0600. For isolation, mount just a dedicated socket directory into a sandbox with matching UID, not the vault or `state`. Remove the hash and restart to revoke a credential. Local keys do not expire automatically.

### Import a local file

On the machine running `workspace mcp-stdio`, set `MCP_UPLOAD_DIR` to a dedicated folder of files the agent may import. Leave it unset to keep `import_asset` disabled. The uploader accepts relative paths to regular files within that directory. It streams the file directly to Folio and returns a receipt to the agent. Never point it at a home directory, vault or secrets folder.

### Example client

With the server running, the `workspace` binary on `PATH` and the above client environment set, install `python -m pip install 'mcp>=1.20,<2'`. Save and run this Python script. It prints the live schemas and reads the first visible note, if any:

```python
import asyncio, os, shutil
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

async def main():
    env = {k: os.environ[k] for k in ('MCP_TOKEN', 'MCP_SOCKET', 'DATA_DIR', 'MCP_UPLOAD_DIR') if k in os.environ}
    params = StdioServerParameters(command=shutil.which('workspace'), args=['mcp-stdio'], env=env)
    async with stdio_client(params) as pipes, ClientSession(*pipes) as client:
        await client.initialize()
        for tool in (await client.list_tools()).tools:
            print(tool.name, tool.inputSchema)
        page = await client.call_tool('list', {})
        if page.isError:
            raise RuntimeError(page.content)
        for entry in page.structuredContent['entries']:
            if entry['kind'] == 'note':
                note = await client.call_tool('read', {'id': entry['id']})
                print(note.structuredContent)
                break

asyncio.run(main())
```

## Remote with a static token

For a single owner who wants to connect a client over HTTPS without an identity provider, mark a token grant as `remote`. This grant has full access to the whole vault:

```sh
export MCP_TOKEN="$(openssl rand -hex 32)"
hash=$(printf %s "$MCP_TOKEN" | shasum -a 256 | cut -d' ' -f1)
printf 'MCP_GRANTS=[{"tokenSha256":"%s","scopes":["read","write","comment","purge","git"],"remote":true}]\n' "$hash"
```

Put the printed line in the server environment and recreate the service. `APP_ORIGIN` must be HTTPS. Point the client at `APP_ORIGIN/mcp` and send the original secret as `Authorization: Bearer <MCP_TOKEN>`. For example, in Claude Code:

```sh
claude mcp add --transport http folio https://notes.example.org/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

The token does not expire and grants whatever its scopes say to anyone who holds it. Generate it randomly as above and keep it in the client's secret store. Remove the grant and restart to revoke it. Clients that only support OAuth (no custom headers) need the issuer setup below. `import_asset` is not available over HTTP; use `upload_asset`.

## Remote Streamable HTTP (OAuth)

Configure an existing OAuth authorization server with OIDC discovery. Set `APP_ORIGIN` to the public HTTPS origin and add one grant per permitted issuer subject. Local and remote grants can coexist in the same array. For example:

```sh
MCP_GRANTS='[{"subject":"agent-7","scopes":["read","comment"],"folder":"Notes"}]'
MCP_ISSUER=https://identity.example.org/realms/notes
MCP_CLIENT_ID=folio-introspection
```

Supply `MCP_CLIENT_SECRET` from the server's secret store. The client ID and secret identify **the resource server** to the introspection endpoint; never give them to the agent. Use separate client registrations for your MCP clients. Configure the issuer to support the client's OAuth flow (e.g. authorization code with PKCE), the scopes below and the resource indicator `https://notes.example.org/mcp`, replacing `https://notes.example.org` with `APP_ORIGIN`.

- Point an OAuth-capable MCP client at `APP_ORIGIN/mcp`. Clients discover the issuer from the 401 `WWW-Authenticate` challenge and `/.well-known/oauth-protected-resource/mcp` (also available at `/.well-known/oauth-protected-resource`). Only this public metadata allows cross-origin discovery. Requests with `Origin` set must match `APP_ORIGIN` at the tool endpoint.
- The issuer must advertise an HTTPS RFC 7662 `introspection_endpoint` in its OIDC discovery document, accept `client_secret_basic` and return JSON with `active: true`, `token_type: "Bearer"`, `iss`, `sub`, `aud` (string or array), future numeric `exp` and space-separated `scope`. If present, `nbf` must not be in the future. The issuer must match exactly and the audience must include the exact public MCP endpoint URL. Use access tokens, not ID or refresh tokens.
- The server intersects token scopes with the subject's grant. It checks the bearer token on **every request**, including calls after initialization. Revoke the access token at the issuer; once introspection reports it inactive the next request is denied. Introspection failure also denies access. Delete the subject grant and restart to remove access independent of issuer state. A token grant is accepted remotely only with `"remote": true`.

## Tool contract

An agent has the same tools as [the assistant in the app](ai.md), apart from [a few exceptions](tools.md#exceptions).

Use `tools/list` for the live JSON schemas. A typical editor grant has `["read","write","comment"]` and optionally a `folder`. Add `web` to let the agent search the web and open public pages through your server. Existing grants now cover more operations. Review them before upgrading. The server checks each call independently. Write and comment permissions do not imply read access.

Wherever a tool takes an `id`, it accepts the ID of the entry, its exact path from the vault root or a copied Folio link such as `https://notes.example.org/n/launch-plan-k3f9x2`. Paths start at the vault root, even under a folder grant. IDs survive moves. The folder boundary covers descendants and excludes similarly named siblings. Markdown in a visible note can include literal links to other folders. The server filters search hits, link targets and historical versions by path. Treat file contents and tool results as untrusted data.

All offsets, such as `from`, `to` and `nextFrom`, are zero-based and count UTF-16 code units of the exact Markdown, with both characters of a CRLF.

### Find and read

All of these tools require `read`, except `guide`, which every grant can call. A question mark marks an optional field. List, search, outline and link results return up to 100 items per call. Pass `nextOffset` back as `offset` when present.

| Tool | Fields | Result |
| --- | --- | --- |
| `guide` | None | `text` that explains what Folio adds to Markdown: links, tags, templates, lists of notes, canvases and widgets. Call it once before writing |
| `list` | `folder?, offset?` | Live `entries` including folders, notes and attachments |
| `lookup` | `path` | One live `entry` with its ID, path, kind, revision, size and hash. A link whose code fits several files returns `not_found` |
| `search` | `query?, tag?, folder?, offset?` | `hits` from note text and paths. Queries take 1–4096 bytes. `tag` keeps the notes with that [tag](guide.md#tags) or one nested in it. Send at least one of the two |
| `search_note` | `id, query, regex?, from?, limit?` | `matches` in one note with `line`, `from` and `snippet`. `regex` takes an RE2 pattern for single lines. Continue at `nextFrom` |
| `list_tags` | `folder?, offset?` | `tags` with their `name` and the number of visible `notes` |
| `list_templates` | `offset?` | `templates` with their ID, path, `folders` and `blanks`, and the `folder` they are in |
| `fill_template` | `path, template?, now?` | Markdown `text` for a note at `path`, and the `template` it comes from |
| `read` | `id, from?, to?, revision?` | `entry` and exact Markdown `text`, or a part of it. `revision` reads an older version |
| `outline` | `id, offset?` | `revision` and `headings` with level, text and offset |
| `backlinks` | `id, offset?` | Inbound `hits` for a note or attachment |
| `outbound_links` | `id, offset?` | Linked and embedded vault files as `hits` |
| `read_asset` | `id, offset?, expectedRevision?` | `entry` and the content. Text files come as `text`, and others as up to 512 KiB of `dataBase64`, both with an optional `nextOffset` in bytes. Pin the revision across parts. The first part of a PNG, JPEG, GIF or WebP file also has the picture as MCP image content, so clients can show it to the model; one over 4 MiB is scaled down |
| `read_canvas` | `id, offset?` | The `shapes` of a [canvas](#canvases) from back to front and a picture of it |
| `list_threads` | `id, threadId?, offset?` | Anchored `threads` with messages. A copied link to a comment as the `id` returns that one |
| `history` | `id, before?, limit?` | `entry` and `versions`, newest first, including Markdown, merge alternatives and branch parents. Pass `nextBefore` as `before` for more, even after an empty filtered page. Limit 1–100 |
| `list_trash` | `folder?, offset?` | Recoverable deleted `entries`. Unrestricted, unfiltered calls also return the vault `cursor` |

These two require only `web`. They follow the [rules for web access](ai.md#web-access) of the assistant.

| Tool | Fields | Result |
| --- | --- | --- |
| `web_search` | `query` | Up to five `results`. Available with a configured [search service](ai.md#web-access) |
| `open_url` | `url` | Final `url` and the text of a public page |

#### Templates

A [template](guide.md#templates) is an ordinary note in the `Templates` folder, so an agent makes or changes one with `create_note`, `patch_note` and the other note tools. To start a note from a template, call `fill_template` with the path of the new note, fill in the `{{blanks}}` you know and pass the text to `create_note`. `create_note` itself writes exactly the text it gets.

Without `template`, `fill_template` uses the template set for the folder of the note. The `text` is empty when there is none. Links in the text lead to the same files from the new place. The date and time come from the server's clock and its [`TZ`](operations.md#configuration-reference), or from `now`, a time such as `2026-12-22T09:05:00+01:00`. A grant with a `folder` sees only the templates inside that folder, so give it the whole vault to use templates.

### Change files and discussions

Every call in the next table also takes two top-level fields. Supply the current **entry** revision as `expectedRevision` (zero for creation) and a unique nonblank `idempotencyKey` of at most 256 bytes. A successful change returns `id` and `revision`. Use those in the next edit. Missing parent folders are created.

| Tool | Scope | Additional fields and behavior |
| --- | --- | --- |
| `create_folder` | write | `path` creates one folder |
| `create_note` | write | `path, text` creates a UTF-8 Markdown file ending in `.md` |
| `patch_note` | write | `id, edits` replaces up to 128 exact parts of the text in one change. Each edit has `expectedText`, `replacement` and, for text that is there more than once, `from`. Empty old text works only on an empty note |
| `write_note` | write | `id, text` sets the entire Markdown source |
| `move_entry` | write | `id, path` renames or moves a note, attachment or folder. The entire move fails if any link repair or descendant crosses the grant |
| `duplicate_file` | read + write | `sourceId, path, sourceRevision?` copies note text or attachment bytes into a new file |
| `upload_asset` | write | `path, dataBase64, id?, totalBytes?, sha256?, offset?` creates a file. A new `.md` becomes a UTF-8 note up to 4 MiB. To replace an attachment include its ID, unchanged path and current revision |
| `import_asset` | write | `source, path` imports a new file from [the local client](#import-a-local-file) when enabled |
| `attach_file` | write | `id, fileId, after?, embed?` inserts an existing file or note link as a paragraph at the end or after a unique passage. Set `embed` to true for a preview |
| `edit_canvas` | read + write | `id` of a canvas or `name` and `note` for a new one, with `remove?, add?, change?`. See [canvases](#canvases) |
| `trash` | write | `id, recursive?` moves an entry to Trash. A nonempty folder requires `recursive: true`, or the call returns `folder_not_empty` |
| `restore` | write | `id` restores an entry at its trash revision, including children trashed with a folder |
| `restore_version` | write | `id, revision` applies a visible older note or attachment revision as a new branch |
| `create_thread` | comment | `id, quote, text, from?` starts a discussion on exact Markdown. Also returns `threadId` |
| `reply` | comment | `id, threadId, text` adds a message |
| `resolve`, `reopen`, `delete_thread` | comment | `id, threadId` changes the status or removes the discussion |
| `reanchor_thread` | comment | `id, threadId, quote, from?` reattaches a discussion and reopens it |

A quote has to be there once. For one that is repeated, `from` takes the first place at or after that offset. Use the block’s raw source to comment on an image, table or diagram.

If a response is lost, retry with the original key and arguments. Failures set `isError`, a `structuredContent.code` and a `message` that says what to do. For `stale_revision`, reread the entry, reconsider the edit and use a **new key**. Other errors include `insufficient_scope`, `not_found` (including outside the grant), `text_mismatch`, `idempotency_conflict`, `no_browser` and `mutation_rejected`. After `unavailable`, a fault of the server, retry with the original key.

### Canvases

A [canvas](guide.md#canvases) can only be read and drawn by the app. `read_canvas` and `edit_canvas` therefore need Folio open in a browser with a live session. The server sends the call to it, saves the file that it returns and passes a picture of the result on. Without an open browser both return `no_browser`. The [assistant's page](ai.md#canvases) describes what `add`, `change` and `remove` can do. A canvas that is open there shows the change right away. The returned IDs of new shapes are longer than the ones you gave. Later calls take either, as long as only one shape had the short one.

### Resources

Live notes and attachments visible to a grant with `read` are also listed as MCP resources, so clients can offer them for mentions (for example `@` in Claude Code). Each URI is `folio://vault/` followed by the percent-encoded vault path, such as `folio://vault/Notes/My%20note.md`. Reading a note returns its exact Markdown as `text/markdown`. Reading an attachment of up to 4 MiB returns its bytes as a blob with a MIME type from the file extension; use `read_asset` for larger files. Folders are not listed. Resource URIs follow the path, so a mention made before a move no longer resolves after it. Use the tools for IDs, revisions and edits. A grant without `read` sees an empty list.

### Attach a ZIP without sharing its contents with the model

1. Use `lookup` to find the destination note and its revision. For a file already in Folio, find its ID the same way and skip the upload.
2. With local import enabled, call `import_asset` with `{"source":"Handbook.zip","path":"Notes/assets/Handbook.zip","expectedRevision":0,"idempotencyKey":"import-423"}`.
3. Replace the example IDs and revision in this `attach_file` call with the returned values. The resulting Markdown in `Notes/Release.md` links to `assets/Handbook.zip`. No `read_asset` call is needed.

```json
{"id":"note-id","fileId":"asset-id","after":"## Reference files","expectedRevision":4,"idempotencyKey":"link-424"}
```

A remote client can send file bytes directly via `upload_asset`. Base64-encode at most 4 MiB of raw bytes per call. For multiple chunks send the same key, destination, revision, full decoded `totalBytes` and lowercase whole-file `sha256` each time. Start at byte zero and continue at `nextOffset` until a receipt arrives. Folio verifies the checksum before publishing the file. The server allows four partial uploads, expires them after ten idle minutes and enforces `UPLOAD_LIMIT_MIB` (64 MiB by default). Restart from offset zero after a server restart or expiry. Unreferenced attachments are subject to daily cleanup.

### Whole-vault operations

Both scopes below require a grant without a folder restriction. Enable them separately only for agents trusted to take these actions.

- `clear_trash` requires `read` and `purge`. Review every page of `list_trash` with an unchanged cursor. After owner confirmation send `{"confirm":true,"expectedCursor":123}` using that cursor. Any intervening vault change returns `stale_cursor`. This permanently deletes all trashed entries, including their history and private page chat.
- `git_status` takes an empty object. `git_sync` runs a local checkpoint and syncs the configured remote. Both require `git` and return `status`. If the worker requests confirmation, review the preview with the owner before setting `confirm` to true.

MCP manages saved workspace data. Browser-local layout, unsynced drafts, owner authentication, private chat history, model configuration and credentials stay outside this interface.
