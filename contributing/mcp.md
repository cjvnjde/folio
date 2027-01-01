# The MCP server

How [internal/bridge](../internal/bridge/) lets agents in. The setup is in the user docs under [Connect an agent](../docs/agents/connect.md), and every tool with its fields under [Tools for agents](../docs/agents/tools.md). For the other direction, where the assistant uses the servers of somebody else, see [Other MCP servers](ai-protocol.md#other-mcp-servers). [Tools for AI](tools.md) says how to add one.

Without `MCP_GRANTS`, there is no socket for local clients, and the public endpoints return 404. An agent that writes files directly would race the server. Over MCP, its changes go through the same checks as those of the editor.

## Two ways in

- **Local:** `workspace mcp-stdio` is a client, not a second vault process. It forwards calls over authenticated Streamable HTTP on a private Unix socket, never over the public endpoint. The socket has mode 0600. For isolation, mount just a dedicated socket directory into a sandbox with a matching UID, not the vault or `state`. `import_asset` exists only here: it accepts relative paths of regular files inside `MCP_UPLOAD_DIR` and streams the file directly to Folio.
- **Remote:** `APP_ORIGIN/mcp` accepts a token grant with `"remote": true`, or OAuth.

- Point an OAuth-capable MCP client at `APP_ORIGIN/mcp`. Clients discover the issuer from the 401 `WWW-Authenticate` challenge and `/.well-known/oauth-protected-resource/mcp` (also available at `/.well-known/oauth-protected-resource`). Only this public metadata allows cross-origin discovery. Requests with `Origin` set must match `APP_ORIGIN` at the tool endpoint.
- The issuer must advertise an HTTPS RFC 7662 `introspection_endpoint` in its OIDC discovery document, accept `client_secret_basic` and return JSON with `active: true`, `token_type: "Bearer"`, `iss`, `sub`, `aud` (string or array), future numeric `exp` and space-separated `scope`. If present, `nbf` must not be in the future. The issuer must match exactly and the audience must include the exact public MCP endpoint URL. Use access tokens, not ID or refresh tokens.
- The server intersects token scopes with the subject's grant. It checks the bearer token on **every request**, including calls after initialization. Revoke the access token at the issuer; once introspection reports it inactive the next request is denied. Introspection failure also denies access. Delete the subject grant and restart to remove access independent of issuer state. A token grant is accepted remotely only with `"remote": true`.

## Rules for every call

- The server checks each call independently. One scope never implies another.
- A folder grant covers what is below that folder, and not siblings with a similar name. Search hits, link targets and old versions are filtered by path. A move fails if a link repair or a descendant crosses the border, and so does a new file whose name notes outside use in a short link to another one. The text of a visible note can still contain links to other folders.
- An `id` is the ID of an entry, its exact path from the vault root, or a copied link. IDs survive moves. In paths and quotes, only the Unicode form of the accents [can differ](tools.md#paths-and-quotes), and in quotes the line breaks of Windows.
- Offsets are zero-based and count UTF-16 code units of the exact Markdown, with both characters of a CRLF.
- A change takes the current **entry** revision and an `idempotencyKey` of at most 256 bytes. A repeated call with the same key and arguments returns the first result.
- `web_search` and `search_papers` are in the list of tools only while the settings allow them. That can change while Folio runs, so each list is made anew. The local program does the same, and looks once a minute so that it can tell its agent about a change.
- `patch_note` makes up to 128 edits in one change, in a note or a text attachment. `read_asset` returns up to 512 KiB at a time, and scales pictures over 4 MiB down.
- What notes and tools return is untrusted data.

## Large uploads

A remote client can send file bytes directly via `upload_asset`. Base64-encode at most 4 MiB of raw bytes per call. For multiple chunks send the same key, destination, revision, full decoded `totalBytes` and lowercase whole-file `sha256` each time. Start at byte zero and continue at `nextOffset` until a receipt arrives. Folio verifies the checksum before publishing the file. The server allows four partial uploads, expires them after ten idle minutes and enforces `UPLOAD_LIMIT_MIB` (64 MiB by default). Restart from offset zero after a server restart or expiry. Attachments that nothing mentions go to the trash with the [daily cleanup](sync.md#trash-and-daily-cleanup).

## Canvases

A [canvas](../docs/write/canvases.md) can only be read and drawn by the app. `read_canvas` and `edit_canvas` therefore need Folio open in a browser with a live session. The server sends the call to it, saves the file that it returns and passes a picture of the result on. Without an open browser both return `no_browser`. The [assistant's page](ai-protocol.md#canvases) describes what `add`, `change` and `remove` can do. A canvas that is open there shows the change right away. The returned IDs of new shapes are longer than the ones you gave. Later calls take either, as long as only one shape had the short one.

## Resources

Live notes and attachments visible to a grant with `read` are also listed as MCP resources, so clients can offer them for mentions (for example `@` in Claude Code). Each URI is `folio://vault/` followed by the percent-encoded vault path, such as `folio://vault/Notes/My%20note.md`. Reading a note returns its exact Markdown as `text/markdown`. Reading an attachment of up to 4 MiB returns its bytes as a blob with a MIME type from the file extension; use `read_asset` for larger files. Folders are not listed. Resource URIs follow the path, so a mention made before a move no longer resolves after it. Use the tools for IDs, revisions and edits. A grant without `read` sees an empty list.

## Prompts

The [skills](../docs/ai/skills.md) that a grant with `read` can see are exposed both through the shared `use_skill` tool and as MCP prompts. Clients show MCP prompts as commands for the person, not as something the model can call. [prompts.go](../internal/bridge/prompts.go) answers `prompts/list` and `prompts/get` from the live vault on each call, because the list differs between grants. The name is the path below `Skills` without `.md` (or the folder path below `Skills` for a `Skill.md` folder skill). Each blank is an optional argument, and an empty one stays a blank. The result is one user message with the text of the note, without its properties, and with today's date. An agent can also discover and load skills on demand with `use_skill`: the [guide](tools.md#the-guide) says how.

## Try it with a script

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
