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
3. Choose the defaults, and models [for hard and for simple work](#use-a-strong-and-a-cheap-model) if you like. Then **Save models**.

The choice counts for all your devices. No restart is needed.

**Which model?** Take one that can use tools, for the chat. If it also sees pictures, you can ask about images. An image model is only for making and changing pictures.

A voice model turns what you [dictate](../write/voice-notes.md) into text, in notes, the chat and comments. With OpenRouter, Folio starts with `elevenlabs/scribe-v3`, because it keeps every language as it was spoken when a recording mixes several. Check **Voice** for another model to change it, or uncheck it to keep recordings without text. With other providers, choose one yourself. It has to work with `/audio/transcriptions`, as `gpt-transcribe` of OpenAI does.

### Use a strong and a cheap model

One chat model is enough for everything. With two or three, each does what it is best at. All of them have to be on for **Chat**, and each has its own thinking level.

| Role | What it does | Without one |
| --- | --- | --- |
| **Chat model** | Answers you and changes your notes | |
| **Advanced model** | Gives advice. The assistant decides itself when to ask it: to plan difficult work, for hard reasoning, or to check a conclusion. You can also say “ask the advanced model” | The assistant works alone |
| **Cheap model** | Searches and reads for the assistant, names your chats and finds emoji | The chat model does it |

**Helpers.** When there is much to read, the assistant sends out up to eight helpers at once, each with a task of its own. They search and read the web and your notes, and report back with quotes and sources. They can't change anything. This is faster, and the conversation stays short, so it costs less too.

Open **Worked for …** above an answer to see what each helper did, and what each model cost.

## 4. Try it

Open a note, press <kbd>Ctrl/⌘</kbd> <kbd>J</kbd> and ask: “What is this note about?” Then go on with [Chat](chat.md), or tell the assistant [how it should always work](memory.md).

## Add web search

The assistant can open a web page that you give it without any setup. To let it **search**:

| You have | Set |
| --- | --- |
| [OpenRouter](https://openrouter.ai) as your provider | Nothing. It searches for you, for about $0.0015 a search |
| A key for the [Brave Search API](https://brave.com/search/api/) | `AI_SEARCH_API_KEY=...` |
| Your own [SearXNG](https://docs.searxng.org) with JSON turned on | `AI_SEARCH_URL=https://search.example.org/search` |

If you have more than one, Folio takes SearXNG first, then Brave, then OpenRouter. `AI_SEARCH_URL=off` turns all searching off.

What the searches of OpenRouter cost is in [the list below an answer](#see-what-an-answer-costs), with the cheap model if you chose one.

### Search for papers

The assistant finds [scientific papers](chat.md#work-with-papers) in [OpenAlex](https://openalex.org), an open index of all fields. This works without any setup, for about 100 searches a day. After that it uses [Crossref](https://www.crossref.org) until the next day, which knows fewer abstracts and no citations.

If you need more, create an account at OpenAlex, copy the free key from its settings, and set `AI_PAPERS_API_KEY`. That is enough for about 1,000 searches a day.

## Add other services

With [MCP servers](mcp-servers.md), the assistant can also use your issue tracker, your calendar and more.

## See what an answer costs

Open **Worked for …** above an answer. At the end of the list is what each model cost, and what the chat cost so far, with all versions of its messages.

Folio takes the first price that it finds:

1. **What the provider says.** OpenRouter tells the exact amount.
2. **Your own price**, in dollars per million tokens. Set it in **Settings → AI → Manage models**, below a model that you turned on. Use this for a model that only you know by its name.
3. **The provider's list of models**, if it has prices.
4. **A public list**, [models.dev](https://models.dev), by the name of the model. So a proxy or a server of your own has prices too, as long as it uses the usual names.

A price from a list shows as “about”. When Folio doesn't know the price of something, the sum says “at least”. With a subscription, it is what the same work would cost with a key.

Your server downloads the public list once a day and sends nothing about you or your models. `AI_PRICE_LIST=off` turns that off.

## Limit how long the assistant works

A question can take hours. Folio doesn't limit how much the assistant reads, and stops it only when it repeats itself again and again. Two settings are there for safety:

| Setting | Default | Meaning |
| --- | ---: | --- |
| `AI_MAX_CALLS` | 1000 | How often one question can call the provider, at most 10000 |
| `AI_MAX_OUTPUT_BYTES` | 1048576 | How much text one call can write, at most 4194304 |

Research with helpers needs hundreds of calls. The first versions of Folio had 32 and 64 in their example settings. If your `.env` still has such a number, delete the line.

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
