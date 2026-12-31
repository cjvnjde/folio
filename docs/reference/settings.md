---
title: All settings
description: Every environment variable of Folio with its default and meaning, for the server, sign-in, AI, agents, Git and files.
---

Folio reads its settings from environment variables. With Docker Compose, write them into `.env` and run `docker compose up -d` after each change. [Choose your setup](../start/choose-your-setup.md) shows which ones you need for what.

Only two are required with Docker: `APP_ORIGIN` and `OWNER_PASSWORD_HASH`.

## Server and sign-in

| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_ORIGIN` | `http://127.0.0.1:8080` | The exact address in the browser, such as `https://notes.example.org`. No path. `http://` is allowed only for this computer: `127.0.0.1`, `localhost` and names that end in `.localhost`. Required with Docker |
| `OWNER_PASSWORD_HASH` | – | The hash of your password, for the first start only. [How to make one](../start/quick-start.md#2-choose-a-password) |
| `OWNER_PASSWORD_HASH_FILE` | – | The path of a file with the hash instead |
| `VAULT_NAME` | `Folio` | The name of your workspace in the app |
| `TZ` | The time zone of the system, `UTC` with Docker | A time zone such as `Europe/Berlin`, for the times of [scheduled tasks](../ai/scheduled-tasks.md#times) and the dates in templates that agents use |
| `DATA_DIR` | `data`, or `/data` with Docker | The folder with everything. Leave it as it is with Docker |
| `LISTEN_ADDR` | `127.0.0.1:8080`, or `0.0.0.0:8080` with Docker | Where the server listens. Leave it as it is with Docker |

## Look and editing

| Variable | Default | Meaning |
| --- | --- | --- |
| `THEME` | `system` | `system`, `light` or `dark`. A choice in **Settings** counts more |
| `VIM_MODE` | `false` | `true` turns on [Vim keys](../organize/shortcuts.md#vim-keys) |

## Files

| Variable | Default | Meaning |
| --- | --- | --- |
| `ATTACHMENT_FOLDER` | – | One folder for all new attachments, such as `Files`. If empty, they go to `assets` next to the note |
| `UPLOAD_LIMIT_MIB` | `64` | The largest file in MiB, from 1 to 512. Your proxy has to allow it too |

## AI provider

[Set up a provider](../ai/set-up.md) explains them. You choose the models in the app.

| Variable | Default | Meaning |
| --- | --- | --- |
| `AI_BASE_URL` | – | The address of a single API, usually ending in `/v1` |
| `AI_API_KEY` | – | Your key for `AI_BASE_URL`. If your own server needs no key, write any word |
| `AI_API_KEY_FILE` | – | The path of a file with the key for `AI_BASE_URL` instead |
| `AI_PROVIDERS` | – | A JSON list of multiple AI providers (`name`, `url`, optional `protocol`, `key` or `keyFile`). `protocol` may be `auto`, `openai`, `openrouter`, `anthropic` or `gemini`. You can also add providers in **Settings → AI → Providers** |
| `SECRETS_KEY` | – | A 32-byte hex or base64 key that encrypts API keys and MCP tokens saved from **Settings** outside your data folder |
| `SECRETS_KEY_FILE` | – | The path of a file with that encryption key instead. Recommended for backups. If you saved keys before, [keep using the same key](../ai/set-up.md#2-add-it-to-folio), or enter them again |
| `LOCAL_HOSTS` | – | Comma-separated `host:port` addresses (such as `127.0.0.1:8317,127.0.0.1:11434`) that **Settings** may connect to for local AI/embedding servers, SearXNG, or MCP servers |
| `AI_SEARCH_API_KEY` | – | A key for the Brave Search API, overriding web search in **Settings → AI → Search** |
| `AI_SEARCH_URL` | – | The address of a SearXNG server, overriding web search in **Settings → AI → Search**. Wins over Brave. Or `off` for no web or paper search at all |
| `AI_PAPERS_API_KEY` | – | A free key for [OpenAlex](../ai/set-up.md#search-for-papers), overriding the key in **Settings → AI → Search** |
| `AI_MAX_CALLS` | `1000` | Calls to the provider for one question, from 1 to 10000 |
| `AI_MAX_OUTPUT_BYTES` | `1048576` | Text that one call can write, up to 4194304 |
| `AI_PRICE_LIST` | `https://models.dev/api.json` | A public list with the [prices of models](../ai/set-up.md#see-what-an-answer-costs), or `off` |
| `AI_SANDBOX_URL` | – | Address of the optional offline [Python sandbox](../install/docker.md#python-sandbox-for-data-analysis) (`unix:///path/to/sandbox.sock` or `http://host:port`). Set automatically when using `compose.sandbox.yaml` |
| `MCP_SERVERS` | – | A JSON list of [other MCP servers](../ai/mcp-servers.md#add-a-server) that the assistant can use. Not for agents that connect to Folio |

With a number outside of its range, AI stays off.

The search settings also count for agents with the scope `web`. The search of OpenRouter is only for the assistant.

## Agents (MCP)

[Connect an agent](../agents/connect.md) explains them.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MCP_GRANTS` | – | A JSON list of agents and what each may do. Lets them connect |
| `MCP_ISSUER` | – | The address of your identity provider. Only for OAuth |
| `MCP_CLIENT_ID` | – | The client ID of Folio at that provider. Only for OAuth |
| `MCP_CLIENT_SECRET` | – | The secret for it. Only for OAuth |
| `MCP_SOCKET` | `state/mcp.sock` in the data folder | Where agents on the same machine connect. Not in `compose.yaml`; add it there if you need it |

These belong to the agent, for the command `workspace mcp-stdio`:

| Variable | Meaning |
| --- | --- |
| `MCP_TOKEN` | The token of this agent |
| `MCP_UPLOAD_DIR` | A folder with files that it may import |

## Git

[Sync with Git](../maintain/git.md) explains them.

| Variable | Default | Meaning |
| --- | --- | --- |
| `GIT_MODE` | `local` | `local`, `backup` or `two-way` |
| `GIT_URL` | – | The HTTPS address of a private repository |
| `GIT_BRANCH` | `main`, or the branch of a repository that your notes came with | The branch there |
| `GIT_USERNAME` | `git` | Your user name at the host |
| `GIT_TOKEN` | – | A token that can read and write this repository |
| `GIT_TOKEN_FILE` | – | The full path of a file with the token instead, outside of your notes |
| `GIT_IDLE` | `2m` | How long to wait after the last change, with a unit: `30s`, `2m` or `1h` |
| `GIT_INTERVAL` | `15m` | The longest time between two records, with a unit |
| `GIT_CA_FILE` | – | The full path of a private certificate, outside of your notes |
| `GIT_PIN` | – | Accepts only this key of the host |

## Docker Compose

Compose itself reads these from the same file:

| Variable | Meaning |
| --- | --- |
| `COMPOSE_FILE` | The Compose files to use, with `:` between them |
| `COMPOSE_PROJECT_NAME` | The first part of the name of the volume. It has to stay the same |

When you build the image yourself, the build argument `FOLIO_BUILD_ID` puts a name of your own next to the version in **Settings → About**.

## Settings in the app

**Settings**, at the bottom of the sidebar, has what you may want to change often. Use the search field at the top of the settings list (or press <kbd>/</kbd>) to find any setting, shortcut, provider, or AI sub-page and jump straight to it.

![The settings: a search field and list of areas at the left, and the AI models beside it](../images/settings.webp)

| Area | What is there | Counts for |
| --- | --- | --- |
| **Appearance** | Theme, font size, width of the page, default emoji skin tone | All your devices |
| **Editor** | Markdown and invisible characters, [spelling](../write/spelling.md) | All your devices, also [your dictionaries](../write/spelling.md#add-a-language) |
| **Shortcuts** | [The keys of the commands](../organize/shortcuts.md#change-the-keys). Not on a phone | All your devices |
| **AI** | [Providers](../ai/set-up.md#2-add-it-to-folio), [MCP servers](../ai/mcp-servers.md#add-a-server), [Search](../ai/set-up.md#add-web-search), [models](../ai/set-up.md#3-choose-models), [instructions](../ai/memory.md#write-instructions), [what the assistant remembers about you](../ai/memory.md), [Work without asking](../ai/mcp-servers.md#be-asked-first) | All your devices. **Notifications on this device** counts for this browser |
| **Git** | [The last record or sync](../maintain/git.md) | Your server |
| **Device** | [Sync status and **Sync now**](../devices/offline.md#is-my-change-safe), whether this device has [a view and settings of its own](../devices/offline.md#go-on-with-another-device), and **Sign out** | This browser |
| **About** | The version, and whether a [newer one](../install/update.md#in-the-browser) is ready | This browser |
