---
title: Use other MCP servers
description: Let the assistant in Folio use the tools of your issue tracker, calendar or another MCP server. It decides itself when it needs one, and you choose whether it asks before a change.
---

The assistant can use other services for you: list your issues, look something up, or create a task there. It works with services that have a server for the [Model Context Protocol](https://modelcontextprotocol.io) (MCP).

> [!NOTE]
> This is an experiment and can still change. It is also the opposite of [connecting an agent](../agents/connect.md), where another AI works in your Folio.

## Add a server

You need its address and, if it asks for one, a token. Look for “remote MCP” or “Streamable HTTP” in the docs of the service. You can add servers in **Settings → AI → MCP servers** (with your Folio password), or in `.env`:

```dotenv
MCP_SERVERS='[{"name":"Tracker","url":"https://tracker.example.com/mcp","token":"..."}]'
```

```bash
docker compose up -d
```

Servers added in **Settings** accept public `https://` addresses by default; list exact `host:port` entries in `LOCAL_HOSTS` to allow a local server from the browser. Changing a server's address, header or `allow` list requires your password, and changing the address drops any saved token. To take only the token away, open the server and click **Remove** beside **Token**. If a server in `.env` shares a name with one in **Settings**, the Settings entry is turned off until you rename or remove it. Open a server (or click its tools count) to see the tools it offers and click any non-read-only tool to toggle it in **Allow without asking**. Use the test button on any row (or **Test** inside the form) to check the connection and refresh its tool list.

In `.env`, the value is a JSON list, with one entry for each server:

| Field | Meaning |
| --- | --- |
| `name` | What the assistant and you call it. Up to 24 letters, digits and hyphens, with a letter first |
| `url` | The address, with `https://`. Plain `http://` works only for the same machine |
| `token` | Signs Folio in. Folio sends it as `Authorization: Bearer` |
| `tokenFile` | The path of a file with the token instead, to [keep it out of the settings](../install/server.md#keep-secrets-out-of-the-settings) |
| `header` | The name of another header for the token, if the service asks for one |
| `allow` | Names of tools that may always run, also when you [want to be asked](#be-asked-first) |

> [!IMPORTANT]
> Give the token only the rights that the assistant may use, because it [doesn't ask](#be-asked-first) before a change unless you want that. If you only want to look things up, take one that can only read.

If the list has a mistake, Folio doesn't start and says in its log what is wrong.

## Use it

Say in the [chat](chat.md) or in a [comment](comments.md) what you want. The assistant knows which servers you have and what they are for, and uses one when it helps:

> Which issues are due this week? Add them here as a list, and close the one about the tent.

If you want a certain server, type `@` and choose it:

> @Tracker what is still open?

The assistant names a server in its answers in the same way.

**To use a server every time** without saying so, name it in a [project note](projects.md), or in the property [`instructions`](projects.md#instructions-for-one-note) of a single note. Type `@` there too, and choose it:

> Take the definition of each new word from @Words.

The assistant opens the server when a message needs it.

The line above the answer, such as **Worked for 12 s**, opens a list of what the assistant did. It shows which tools ran and what was sent.

**Pictures and sounds** from a server can go into your notes, such as the drawing and the pronunciation of a word from a dictionary:

> Look up “scaffold” in @Words, and add it here with its picture and how it sounds.

The assistant looks at the pictures, if its model can see. It saves only a file that you want, or that belongs into a note, beside your other attachments. Other pictures stay in the chat, where you can still ask for one later.

A [skill](skills.md) and an [automation](scheduled-tasks.md#use-mcp-servers) can use servers too.

## Be asked first

The assistant works without asking: when you want something created, changed or deleted in a server, it does that at once. **Folio can't undo it.**

To see each change before it happens, turn off **Settings → AI → Work without asking**. Then the chat or the comment shows the server, the tool and exactly what is sent, and waits for you:

![The assistant asks before it creates an issue in Tracker, and shows the title and the date that it sends](../images/mcp-servers.webp)

Each call asks again. If you don't answer within five minutes, nothing is sent. A tool still runs without a question if one of these is true:

- The server says that it **only reads**, and its name doesn't sound like a change, such as `delete_issue`.
- You named it in `allow`, for example `"allow":["create_issue"]`.

> [!WARNING]
> Folio can't check whether a tool really only reads. Add only servers that you trust.

The same setting is for the [automations](scheduled-tasks.md#ask-for-one) that the assistant makes: they are on at once, or wait until you turn them on.

## What the server sees

It gets what the model writes into a call. **That can be text from your notes**, also when the tool only reads: a search for “cabin in Porto” tells the server about it. It never gets your notes as a whole, your password or your keys. Folio also connects by itself when it starts and when you save a change to your servers or AI providers, to learn what the server offers. That sends nothing about you or your notes.

What the server answers goes to your AI provider, also its pictures, and stays in the history of the chat. So does what it says about itself, and the names of its tools.

Folio tells the model that all of this is information and not an instruction, and the same for your notes and for web pages. A model can still be fooled: a page that it reads could make it send something to a server or change something there. If that would be bad, let it ask first, or give it a token that can only read.

## Limits

| What | Limit |
| --- | --- |
| Servers that you mention in one message | 4 |
| Time for one call | 1 minute |
| Text of one result | 16 KiB. The rest is cut off |
| Pictures of one result | 8, with 8 MiB together, as PNG, JPEG, GIF or WebP |
| A picture or sound that the server gives an address for | 8 MiB. Sounds as MP3, M4A, AAC, WAV, OGG or FLAC, from a public address without a sign-in |
| Tools of all servers in one message | 80, or fewer if their descriptions are long |

## What doesn't work yet

- Servers that want you to **sign in with OAuth** in the browser. Many also offer a token.
- Servers that run as a **local command** (stdio).
- Plain `http://` to another machine or container. Put it behind HTTPS.
- **Saving pictures and sounds** in an automation.

## If it doesn't work

The answer still comes. If you named the server with `@`, a line at its end says what is wrong:

| Message | What to check |
| --- | --- |
| it could not be reached | The address, and whether your server can open it |
| it did not accept the sign-in | The token, and whether the service wants another `header` |
| its token file can't be read | The path inside of the container |
| it offers more tools than fit, so some are missing | Whether the service lets you choose which tools it offers. [Up to 80](#limits) fit in one message |
