---
title: Use other MCP servers
description: Let the assistant in Folio use the tools of your issue tracker, calendar or another MCP server. Mention it with an at sign, and allow each change yourself.
---

The assistant can use other services for you: list your issues, look something up, or create a task there. It works with services that have a server for the [Model Context Protocol](https://modelcontextprotocol.io) (MCP).

> [!NOTE]
> This is an experiment and can still change. It is also the opposite of [connecting an agent](../agents/connect.md), where another AI works in your Folio.

![The assistant asks before it creates an issue in Tracker, and shows the title and the date that it sends](../images/mcp-servers.webp)

## Add a server

You need its address and a token. Look for “remote MCP” or “Streamable HTTP” in the docs of the service. Then add a line to `.env`, or to the settings of your platform:

```dotenv
MCP_SERVERS='[{"name":"Tracker","url":"https://tracker.example.com/mcp","token":"..."}]'
```

```bash
docker compose up -d
```

The value is a JSON list, with one entry for each server:

| Field | Meaning |
| --- | --- |
| `name` | What you type after `@`. Up to 24 letters, digits and hyphens |
| `url` | The address, with `https://`. Plain `http://` works only for the same machine |
| `token` | Signs Folio in. Folio sends it as `Authorization: Bearer` |
| `tokenFile` | The path of a file with the token instead, to [keep it out of the settings](../install/server.md#keep-secrets-out-of-the-settings) |
| `header` | The name of another header for the token, if the service asks for one |
| `allow` | Names of tools that may run [without asking you](#what-asks-you-first) |

Give the token only the rights that you need. If you only want to look things up, take one that can only read.

If the list has a mistake, Folio doesn't start and says in its log what is wrong.

## Use it

Type `@` in the [chat](chat.md) and choose the server. Then say what you want:

> @Tracker which issues are due this week? Add them here as a list.

The mention counts for **this message only**. The assistant remembers what it found, but to ask the server again, mention it again. Without a mention, Folio doesn't contact the server, and the model doesn't know about it.

The line above the answer, such as **Worked for 12 s**, opens a list of what the assistant did. It shows which tools ran and what was sent.

A [saved prompt](saved-prompts.md) can mention a server too. Comments can't. In a [scheduled task](scheduled-tasks.md#use-mcp-servers) you choose the servers, and what they may do, when you turn it on.

## What asks you first

Before a tool may change something, the chat shows the server, the tool and exactly what is sent. Choose **Allow** or **Don’t allow**. Each call asks again. If you don't answer within five minutes, nothing is sent.

A tool runs without a question only if one of these is true:

- The server says that it **only reads**, and its name doesn't sound like a change, such as `delete_issue`.
- You named it in `allow`, for example `"allow":["create_issue"]`.

> [!WARNING]
> Folio can't check whether a tool really only reads. Add only servers that you trust.

## What the server sees

It gets what the model writes into a call. **That can be text from your notes**, also when the tool only reads: a search for “cabin in Porto” tells the server about it. It never gets your notes as a whole, your password or your keys.

What the server answers goes to your AI provider, and stays in the history of the chat. Folio tells the model that it is information and not an instruction. A model can still be fooled, so read what a question sends before you allow it.

## Limits

| What | Limit |
| --- | --- |
| Servers in one message | 4 |
| Calls in one message | 24 |
| Time for one call | 1 minute |
| Text of one result | 16 KiB. The rest is cut off |
| Tools of all servers in one message | 80 |

## What doesn't work yet

- Servers that want you to **sign in with OAuth** in the browser. Many also offer a token.
- Servers that run as a **local command** (stdio).
- Plain `http://` to another machine or container. Put it behind HTTPS.

## If it doesn't work

The answer still comes. A line at its end says what is wrong with the server:

| Message | What to check |
| --- | --- |
| it could not be reached | The address, and whether your server can open it |
| it did not accept the sign-in | The token, and whether the service wants another `header` |
| its token file can't be read | The path inside of the container |
