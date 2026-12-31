---
title: Choose your setup
description: What you need for each part of Folio, from a private notebook on one computer to AI, agents and backups, and which settings turn it on.
---

Folio needs only two settings to work: its address and your password. Everything else is off until you turn it on. Find what you want below, and set only that.

## What you want, and what it takes

| I want… | I need | Settings | Guide |
| --- | --- | --- | --- |
| Notes on one computer | Docker, or Go and Node | `APP_ORIGIN`, `OWNER_PASSWORD_HASH` | [Quick start](quick-start.md) |
| Notes on all my devices | A server with a domain and HTTPS | `APP_ORIGIN` with `https://` | [Docker on a server](../install/server.md) |
| An app on my phone, and to work offline | The server above. HTTPS is required | None | [Install as an app](../devices/install-as-an-app.md) |
| To ask AI about my notes and have it write | A key of an AI provider | **Settings → AI → Providers**, `AI_PROVIDERS`, or `AI_BASE_URL` and `AI_API_KEY` | [Set up a provider](../ai/set-up.md) |
| AI that makes and edits pictures | A provider with an image model | The same, then choose the model in **Settings** | [AI and pictures](../ai/pictures.md) |
| To [dictate](../write/voice-notes.md) instead of typing | A provider with a voice model, and HTTPS | The same | [Choose models](../ai/set-up.md#3-choose-models) |
| AI that does something every morning | A provider, and your time zone | The same, and `TZ` | [Scheduled tasks](../ai/scheduled-tasks.md) |
| AI that searches the web and scientific papers | Papers: nothing more. The web: a provider with its own search, a key for Brave Search, Tavily or Exa, or a SearXNG server | **Settings → AI → Search**, `AI_SEARCH_API_KEY` or `AI_SEARCH_URL` | [Web search](../ai/set-up.md#add-web-search) |
| AI that runs verified Python math, statistics and plots | Docker with `compose.sandbox.yaml` | `COMPOSE_FILE` with `compose.sandbox.yaml`, or `AI_SANDBOX_URL` | [Python sandbox](../install/docker.md#python-sandbox-for-data-analysis) |
| Claude Code or another agent in my notes, from anywhere | HTTPS and a token | `MCP_GRANTS` | [Connect with a token](../agents/connect.md#connect-over-https-with-a-token) |
| An agent on the same machine only | A token | `MCP_GRANTS` there, `MCP_TOKEN` for the agent | [Connect on the same machine](../agents/connect.md#connect-on-the-same-machine) |
| An agent that signs in with OAuth | An identity provider | `MCP_GRANTS`, `MCP_ISSUER`, `MCP_CLIENT_ID`, `MCP_CLIENT_SECRET` | [Connect with OAuth](../agents/connect.md#connect-with-oauth) |
| A copy of my notes on GitHub | A private repository and a token | `GIT_MODE=backup`, `GIT_URL`, `GIT_TOKEN` | [Sync with Git](../maintain/git.md) |
| To edit the notes on GitHub too | The same | `GIT_MODE=two-way` | [Sync with Git](../maintain/git.md) |
| To be able to restore everything | A copy of the whole volume | None | [Back up and restore](../maintain/back-up.md) |
| Vim keys | – | `VIM_MODE=true` | [Shortcuts](../organize/shortcuts.md#vim-keys) |

> [!TIP]
> Start with the first or second row and check that your notes work. Then add one thing at a time, so that you know what to look at when something fails.

## How to change a setting

Settings are environment variables of the server. With Docker Compose they are in the file `.env` next to `compose.yaml`:

```dotenv
APP_ORIGIN=https://notes.example.org
AI_BASE_URL=https://openrouter.ai/api/v1
AI_API_KEY=sk-...
```

After a change, start the server again with `docker compose up -d`. `docker compose restart` is not enough, because it keeps the old settings.

The text size, the page width and the AI models are not in this file. You choose them in the app, under **Settings**. The theme is there too: `THEME` in this file is only what a new browser starts with.

[All settings](../reference/settings.md) lists every variable with its default.
