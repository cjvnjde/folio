---
title: Connect an agent
description: Let Claude Code and other AI agents read and edit your Folio notes over MCP, with a token or OAuth, and limit what they may do.
---

Folio has a server for the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). An agent such as Claude Code can search your notes, write new ones, answer comments, draw on canvases and fill sheets. It has most tools of the [assistant in the app](../ai/chat.md), but can't make pictures, use other MCP servers, or see your chats and what Folio remembers about you.

You don't need an AI provider in Folio for this. The agent brings its own model.

This page is about agents that work in Folio. For the other direction, see how the assistant can [use other MCP servers](../ai/mcp-servers.md).

## Which way fits?

| The agent runs… | Use |
| --- | --- |
| On another computer, and can send a header with a token | [HTTPS with a token](#connect-over-https-with-a-token). This is the simplest |
| On the same machine as Folio | [The local program](#connect-on-the-same-machine) |
| In a service that can only sign in with OAuth | [OAuth](#connect-with-oauth) |

## Connect over HTTPS with a token

Your Folio needs an address with `https://`.

### 1. Make a token

```bash
export MCP_TOKEN="$(openssl rand -hex 32)"
hash=$(printf %s "$MCP_TOKEN" | openssl dgst -sha256 -r | cut -d' ' -f1)
printf "MCP_GRANTS='[{\"tokenSha256\":\"%s\",\"scopes\":[\"read\",\"write\",\"comment\"],\"remote\":true}]'\n" "$hash"
```

The agent gets the token. Folio gets only its hash, in the line that this prints.

### 2. Give Folio the line

Add it to `.env`, and start Folio again with `docker compose up -d`. If your platform has a form for settings, enter the value without the single quotes around it.

### 3. Connect the agent

For Claude Code:

```bash
claude mcp add --transport http folio https://notes.example.org/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

Other clients need the same two things: the address `https://notes.example.org/mcp`, and the header `Authorization: Bearer` with your token. Many read a file like this:

```json
{
  "mcpServers": {
    "folio": {
      "type": "http",
      "url": "https://notes.example.org/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

### 4. Try it

Ask the agent: “List the notes in my Folio.”

> [!WARNING]
> The token works for everyone who has it, and doesn't expire. Keep it like a password. To take it back, remove its line from `MCP_GRANTS` and start Folio again.

## Permissions

Each agent gets a **grant**: a list of what it may do.

| Scope | The agent may… |
| --- | --- |
| `read` | Read and search notes and files, with their versions |
| `write` | Create, change, move and delete notes and files. Deleted ones go to the trash |
| `comment` | Write, resolve and delete comments. A deleted comment is gone for good |
| `web` | Open web pages and search for papers through your server, and search the web if you [set up Brave, SearXNG, Tavily or Exa](../ai/set-up.md#add-web-search) |
| `purge` | Empty the trash for good |
| `git` | Start a [Git sync](../maintain/git.md) |
| `logs` | Read saved AI chats (with costs, activity and transcripts) and full AI provider call logs captured when **Log AI calls** is enabled in Settings → AI |

One scope doesn't include another: an agent that should change notes usually needs `read` too.

### Only one folder

Add `folder` to keep an agent inside one folder. It doesn't see the rest. Create the folder yourself first, because the agent can't:

```json
[{"tokenSha256":"…","scopes":["read"],"folder":"Projects","remote":true}]
```

`purge`, `git` and `logs` don't work with a folder, because they are about the whole vault. An agent sees your templates and skills only if they are in its folder.

### Several agents

Make a token for each agent, and put all grants into the one list. You can then take one back without touching the others:

```json
[
  {"tokenSha256":"…","scopes":["read","write","comment"],"remote":true},
  {"tokenSha256":"…","scopes":["read"],"folder":"Projects","remote":true}
]
```

## Connect on the same machine

Without `"remote":true`, a token works only through a private socket on the machine of Folio. The program `workspace mcp-stdio` connects an agent to it.

1. Make a token as above, but leave out `,\"remote\":true`.
2. Add the line to the settings of Folio, and start it again.
3. Tell your agent to run the program. For Folio [without Docker](../install/without-docker.md):

```json
{
  "mcpServers": {
    "folio": {
      "command": "/opt/folio/workspace",
      "args": ["mcp-stdio"],
      "env": { "MCP_TOKEN": "YOUR_TOKEN", "DATA_DIR": "/var/lib/folio" }
    }
  }
}
```

For Folio in Docker, let the container run it. `docker compose ps` shows the name of yours:

```json
{
  "mcpServers": {
    "folio": {
      "command": "docker",
      "args": ["exec", "-i", "-e", "MCP_TOKEN", "folio-workspace-1", "/app/workspace", "mcp-stdio"],
      "env": { "MCP_TOKEN": "YOUR_TOKEN" }
    }
  }
}
```

The agent has to run as the user that Folio runs as, or be allowed to use Docker. The socket is at `state/mcp.sock` in the data folder. Set `MCP_SOCKET` on both sides for another place. With Docker, add it to `compose.yaml` first.

### Let it import files

Set `MCP_UPLOAD_DIR` for `mcp-stdio` to a folder. The agent can then put files from there into your vault, without sending them through the model. Use a folder only for this, never your home folder. With Docker, it is a folder inside the container, and `docker exec` needs one more `-e` for the setting.

## Connect with OAuth

Use this if you have an identity provider with OpenID Connect, such as Keycloak, or if a client can only sign in. Folio checks each token with your provider.

```dotenv
MCP_GRANTS='[{"subject":"agent-7","scopes":["read","comment"]}]'
MCP_ISSUER=https://identity.example.org/realms/notes
MCP_CLIENT_ID=folio-introspection
MCP_CLIENT_SECRET=...
```

`subject` is the ID of the user or service at your provider, the `sub` of its tokens. The client ID and secret are for Folio itself, never for the agent.

Your provider has to:

- Have a discovery document with an HTTPS **introspection endpoint** (RFC 7662) that accepts the client ID and secret as Basic authentication. Its answer needs `active`, `iss`, `sub`, `aud`, `exp`, `scope` and the `token_type` `Bearer`.
- Issue access tokens for the audience `https://notes.example.org/mcp`, with your address.
- Offer the scopes from the [table above](#permissions). An agent gets what both its token and its grant allow.

Then give the client the address `https://notes.example.org/mcp`. It finds your provider by itself.

> [!NOTE]
> If the grants are not valid or the provider can't be reached, Folio doesn't start. Remove the `MCP_` settings to use your notes while you look for the mistake.

## Stay safe

- Give an agent only the scopes and the folder that it needs.
- Everything that an agent changes is in the [version history](../organize/version-history.md), and what it deletes is in the trash for 30 days.
- A note or web page can contain text that tries to give your agent orders. Be careful with `write` and `web` together.
- Never give an agent the data folder, your password or your browser session instead of a token.
