---
title: Set up a provider
description: Connect Folio to OpenRouter, OpenAI, a local model or any other provider with an OpenAI-compatible API, and choose your models.
---

Folio doesn't come with an AI model. You connect a provider that you choose, with your own key. Two settings turn it on, and you choose the models in the app.

## 1. Get a key

Any service with an **OpenAI-compatible** API works, if its model can use tools (also called function calling). Create a key there. For example:

| Provider | `AI_BASE_URL` |
| --- | --- |
| [OpenRouter](https://openrouter.ai), many models with one key | `https://openrouter.ai/api/v1` |
| [OpenAI](https://platform.openai.com) | `https://api.openai.com/v1` |
| Your own server, such as Ollama, vLLM or LiteLLM | Its address with HTTPS, usually ending in `/v1` |

## 2. Add it to Folio

In `.env`, or in the environment of your platform:

```dotenv
AI_BASE_URL=https://openrouter.ai/api/v1
AI_API_KEY=sk-...
```

```bash
docker compose up -d
```

The address ends before `/chat/completions`. The key stays on your server, and browsers never see it. To keep it out of the settings, [put it into a file](../install/server.md#keep-secrets-out-of-the-settings) and set `AI_API_KEY_FILE`.

> [!NOTE]
> Plain `http://` is allowed only for the same machine, such as `http://127.0.0.1:11434/v1`. Inside a Docker container, that address is the container itself. A model on the host therefore needs an address with HTTPS, or Folio [without Docker](../install/without-docker.md).

## 3. Choose models

Open **Settings → AI → Manage models**.

![The list of models of the provider, with Chat, Image and Voice to turn each one on](../images/ai-models.webp)

1. Search for a model, and check **Chat**, **Image** or **Voice**. You can enable several for chat and pictures, and switch in the chat.
2. For a chat model, choose its thinking levels, if it has any.
3. Choose the defaults and **Save models**.

The choice counts for all your devices. No restart is needed.

**Which model?** Take one that can use tools, for the chat. If it also sees pictures, you can ask about images. An image model is only for making and changing pictures.

A voice model turns what you [dictate](../write/voice-notes.md) into text, in notes, the chat and comments. With OpenRouter, Folio starts with `elevenlabs/scribe-v3`, because it keeps every language as it was spoken when a recording mixes several. Check **Voice** for another model to change it, or uncheck it to keep recordings without text. With other providers, choose one yourself. It has to work with `/audio/transcriptions`, as `gpt-transcribe` of OpenAI does.

## 4. Try it

Open a note, press <kbd>Ctrl/⌘</kbd> <kbd>J</kbd> and ask: “What is this note about?” Then go on with [Chat](chat.md), or tell the assistant [how it should always work](memory.md).

## Add web search

The assistant can open a web page that you give it without any setup. To let it **search**, add one of these:

| You have | Set |
| --- | --- |
| A key for the [Brave Search API](https://brave.com/search/api/) | `AI_SEARCH_API_KEY=...` |
| Your own [SearXNG](https://docs.searxng.org) with JSON turned on | `AI_SEARCH_URL=https://search.example.org/search` |

If you set both, SearXNG is used.

## Add other services

With [MCP servers](mcp-servers.md), the assistant can also use your issue tracker, your calendar and more.

## Limit what a question can cost

| Setting | Default | Meaning |
| --- | ---: | --- |
| `AI_MAX_CALLS` | 64 | How often one question can call the provider, at most 128 |
| `AI_MAX_OUTPUT_BYTES` | 65536 | How much text one call can write, at most 262144 |
| `AI_MAX_READ_BYTES` | 262144 | How much text one question can look up in notes and on the web, at most 1048576. A model that reads less at once gets less |

Research that opens many pages costs the most. Lower `AI_MAX_READ_BYTES` to make it cheaper, or raise it for a model with a large context.

They count for each run of a [scheduled task](scheduled-tasks.md) too. These are no limits for money. Set a budget with your provider for that. A number that is not allowed turns AI off.

## Turn it off

- **On one device:** **Settings → AI → Enable AI features**. This hides comments too.
- **Everywhere:** remove `AI_BASE_URL` and start Folio again.

## If it doesn't work

| You see | Check |
| --- | --- |
| No models in the list | The address and the key. The server has to reach `AI_BASE_URL/models` |
| An error after each question | Whether the model can use tools, and whether you have credit |
| The whole answer at once, at the end | [Buffering in your proxy](../install/server.md#with-another-proxy) |
| Recordings get no text | Whether the model with **Voice** can write down speech. Many providers don't say which ones can |
| No chat at all | **Settings → AI → Enable AI features**, and that a chat model is enabled |
