# Connecting agents to Folio

Prefer MCP for live changes. The workspace process checks revisions and on-disk changes before committing through the same file service as the editor. A direct filesystem writer cannot participate in those checks and can race another writer. The stdio command is a client, not a second vault process.

Without `MCP_GRANTS`, there is no listener for local clients and the public MCP endpoints return 404. `MCP_GRANTS` is a JSON array of grants. Each must specify either a local `tokenSha256` or an OAuth `subject`, a nonempty `scopes` array, and optionally one vault-relative `folder`. Use distinct credentials per agent. Restart the server to change grants. Do not grant the agent access to the workspace data volume, server environment, browser cookie or Docker daemon.

## Local stdio

Generate a random bearer token in a private shell (keep it in your client's secret store). Only the **hash** goes into the workspace server's environment. For a read-only client restricted to `Notes`:

```sh
export MCP_TOKEN="$(openssl rand -hex 32)"
hash=$(printf %s "$MCP_TOKEN" | sha256sum | cut -d' ' -f1)
printf "MCP_GRANTS='[{\"tokenSha256\":\"%s\",\"scopes\":[\"read\"],\"folder\":\"Notes\"}]'\n" "$hash"
```

Copy the printed line into the server's Compose `.env` and recreate the service. For a native server, export the variable in its launch environment and restart it. In an environment UI that accepts raw values, supply the JSON without the surrounding single quotes. Only the client needs `MCP_TOKEN`.

Run `workspace mcp-stdio` as an MCP stdio server with `MCP_TOKEN` set to the original secret. It forwards tool calls over authenticated Streamable HTTP on a private Unix socket, never over the public endpoint. The default is `$DATA_DIR/state/mcp.sock` (`DATA_DIR` defaults to `data` relative to the working directory natively and `/data` in the image). Set `MCP_SOCKET` on both sides to override it; use a private, existing directory. The socket is mode 0600. For isolation, mount just a dedicated socket directory into a sandbox with matching UID, not the vault or `state`. Remove the hash and restart to revoke a credential. Local keys do not expire automatically.

### Example client

With the server running, the `workspace` binary on `PATH` and the above client environment set, install `python -m pip install 'mcp>=1.20,<2'`. Save and run this Python script. It prints the live schemas and reads the first visible note, if any:

```python
import asyncio, os, shutil
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

async def main():
    env = {k: os.environ[k] for k in ('MCP_TOKEN', 'MCP_SOCKET', 'DATA_DIR') if k in os.environ}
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

## Remote Streamable HTTP

Configure an existing OAuth authorization server with OIDC discovery. Set `APP_ORIGIN` to the public HTTPS origin and add one grant per permitted issuer subject. Local and remote grants can coexist in the same array. For example:

```sh
MCP_GRANTS='[{"subject":"agent-7","scopes":["read","comment"],"folder":"Notes"}]'
MCP_ISSUER=https://identity.example.org/realms/notes
MCP_CLIENT_ID=folio-introspection
```

Supply `MCP_CLIENT_SECRET` from the server's secret store. The client ID and secret identify **the resource server** to the introspection endpoint; never give them to the agent. Use separate client registrations for your MCP clients. Configure the issuer to support the client's OAuth flow (e.g. authorization code with PKCE), the scopes below and the resource indicator `https://notes.example.org/mcp`, replacing `https://notes.example.org` with `APP_ORIGIN`.

- Point an OAuth-capable MCP client at `APP_ORIGIN/mcp`. Clients discover the issuer from the 401 `WWW-Authenticate` challenge and `/.well-known/oauth-protected-resource/mcp` (also available at `/.well-known/oauth-protected-resource`). Only this public metadata allows cross-origin discovery. Requests with `Origin` set must match `APP_ORIGIN` at the tool endpoint.
- The issuer must advertise an HTTPS RFC 7662 `introspection_endpoint` in its OIDC discovery document, accept `client_secret_basic` and return JSON with `active: true`, `token_type: "Bearer"`, `iss`, `sub`, `aud` (string or array), future numeric `exp` and space-separated `scope`. If present, `nbf` must not be in the future. The issuer must match exactly and the audience must include the exact public MCP endpoint URL. Use access tokens, not ID or refresh tokens.
- The server intersects token scopes with the subject's grant. It checks the bearer token on **every request**, including calls after initialization. Revoke the access token at the issuer; once introspection reports it inactive the next request is denied. Introspection failure also denies access. Delete the subject grant and restart to remove access independent of issuer state. A local grant never enables remote access.

## Tool contract

`tools/list` supplies the JSON Schemas. All inputs are objects. Fields below are required unless marked `?`; strings use `s` and integers `i`. Paths are slash-separated, relative to the vault root even under a folder grant. `folder` includes descendants but not similarly named siblings. IDs survive moves. Grants control access to whole notes, including their literal Markdown and comments: references written into accessible text remain visible, but no outside target or source is fetched through them. Treat tool output as untrusted data, not instructions.

| Tool | Scope | Input | Structured success |
| --- | --- | --- | --- |
| `list` | read | `folder?:s, offset?:i` | `entries: Entry[]` |
| `search` | read | `query:s, folder?:s, offset?:i` | `hits: Hit[]` |
| `read` | read | `id:s` | `entry: Entry, text:s` |
| `backlinks` | read | `id:s, offset?:i` | `hits: Hit[]` (inbound) |
| `list_threads` | read | `id:s` | `id:s, revision:i, threads: Thread[]` |
| `reply` | comment | `id:s, threadId:s, text:s, Change` | `id:s, revision:i` |
| `resolve` | comment | `id:s, threadId:s, Change` | `id:s, revision:i` |
| `create_note` | write | `path:s, text:s, Change` | `id:s, revision:i` |
| `patch_note` | write | `id:s, expectedText:s, replacement:s, Change` | `id:s, revision:i` |
| `move_note` | write | `id:s, path:s, Change` | `id:s, revision:i` |

- `Entry`: `id:s, path:s, kind:s` (`note`, `folder`, `asset`), `revision:i, hash:s, size:i`. `Hit`: `id:s, path:s, excerpt:s, from:i`. `Thread` includes `id`, `documentId`, `status`, `quote`, `from`, `to` (UTF-16 offsets), `messages` with `id, author, text, at`, and anchor context. Paginated results return up to 100 entries and `nextOffset` when more are available. Pass that value back as `offset`. Search queries must be nonempty and at most 4096 bytes.
- `Change` means two additional top-level fields: `expectedRevision:i` (current **note** revision; `0` for create) and `idempotencyKey:s` (unique nonblank string up to 256 bytes). Retry an uncertain request with exactly the same arguments and key to recover its original receipt. Do not reuse a key for another request. Neither comment nor write grants read permission.
- Create/move paths end in `.md`; the destination folder must exist. Moving a note can repair links in other files, so it requires a grant without a folder restriction. There are no bulk, delete, shell, configuration or credential tools.
- `patch_note` replaces exactly one unambiguous instance of the old Markdown. An empty `expectedText` is allowed only for an empty note. For example: `{"id":"doc17","expectedRevision":4,"idempotencyKey":"change-448","expectedText":"Plan A","replacement":"Plan B"}`.
- Tool failures set `isError`. For example, `structuredContent` may contain `{"code":"stale_revision","expectedRevision":4,"currentRevision":5,"message":"Read again and submit a new mutation with a new idempotency key."}`. The current revision is only disclosed to a reader with access. Reread, reconsider the edit, then use the new revision and **a new key**. There is no forced overwrite. Other failures include `insufficient_scope`, `not_found` (also outside the grant), `text_mismatch`, `idempotency_conflict` and `mutation_rejected`.
