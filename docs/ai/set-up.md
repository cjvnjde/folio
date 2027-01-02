---
title: Set up a provider
description: Connect Folio to OpenRouter, OpenAI, Anthropic, Google Gemini, a local model or any OpenAI-compatible provider, and choose your models.
---

Folio doesn't come with an AI model. You connect one or more providers that you choose, with your own keys, and choose the models in the app.

## 1. Get a key

Folio speaks native **Anthropic** and **Google Gemini** protocols, **OpenRouter**, and any **OpenAI-compatible** API, as long as its model can use tools (also called function calling). Create a key there. For example:

| Provider | `AI_BASE_URL` |
| --- | --- |
| [OpenRouter](https://openrouter.ai), many models with one key | `https://openrouter.ai/api/v1` |
| [OpenAI](https://platform.openai.com) | `https://api.openai.com/v1` |
| [Anthropic](https://console.anthropic.com) (native protocol) | `https://api.anthropic.com` |
| [Google AI Studio](https://aistudio.google.com) (native Gemini protocol, with model filtering, image editing and voice) | `https://generativelanguage.googleapis.com/v1beta` |
| Your own server, such as Ollama, vLLM or LiteLLM | Its address, usually ending in `/v1` |

## 2. Add it to Folio

You can add one or more providers either in the app or in `.env` (or mix both):

- **In the app:** open **Settings → AI → Providers**, click **+**, enter a name, the API address, your key and your Folio password. Folio detects OpenRouter, Anthropic and Google Gemini automatically from the address (click **Change** beside the detected protocol to override it for a custom proxy). Changing a provider's address later deletes its saved key, turns its models off and asks for your password again. Use the test button on any row (or **Test** inside the form) to verify connectivity and see how many models are available.
- **In `.env` for one provider:**

```dotenv
AI_BASE_URL=https://openrouter.ai/api/v1
AI_API_KEY=sk-...
```

- **In `.env` for several providers** (for example OpenRouter, Google AI Studio and a local proxy together):

```dotenv
AI_PROVIDERS='[{"name":"openrouter","url":"https://openrouter.ai/api/v1","keyFile":"/run/secrets/openrouter"},{"name":"claude","url":"https://api.anthropic.com","protocol":"anthropic","keyFile":"/run/secrets/anthropic"},{"name":"gemini","url":"https://generativelanguage.googleapis.com/v1beta","protocol":"gemini","keyFile":"/run/secrets/gemini"},{"name":"proxy","url":"http://127.0.0.1:8317/v1","key":"local"}]'
```

```bash
docker compose up -d
```

Folio automatically detects OpenRouter, Anthropic and Google Gemini from their standard hosts (including existing Google AI Studio `/v1beta/openai` addresses when no `protocol` is set). For custom proxies speaking a native protocol, set `"protocol"` to `"anthropic"`, `"gemini"`, `"openrouter"` or `"openai"` in `AI_PROVIDERS`. The address ends before `/chat/completions`, `/v1/messages` or `/models`. Keys stay on your server, and browsers never see them.

- **Local proxies from Settings:** **Settings → AI → Providers** accepts public `https://` addresses by default. To add a local proxy or embedding server (such as Ollama or llama-server) from the browser, list its exact `host:port` in `LOCAL_HOSTS` (for example `LOCAL_HOSTS=127.0.0.1:11434`). Local providers don't require an API key.
- **Backups and encryption:** keys added in **Settings** are stored encrypted in `state/app.sqlite`. Without `SECRETS_KEY_FILE` (or `SECRETS_KEY`), Folio keeps an automatic key file in `state/secrets.key`, which travels with full data-folder backups. Set `SECRETS_KEY_FILE` to a 32-byte key file outside your data folder to keep backups free of usable keys. If you saved keys before, stop Folio, move `state/secrets.key` out of the data folder and use it as that file. With a new key Folio can't read them, and you have to enter them again in **Settings**.
- **Duplicate names:** if a provider in `.env` has the same name as one in **Settings**, the one from **Settings** is turned off until you rename or remove it.

> [!NOTE]
> An address with plain `http://` works too, but then your key and your notes travel without encryption. Use it only on the same machine or in a network that you trust. Inside a Docker container, `127.0.0.1` is the container itself, not the machine that it runs on.

## 3. Choose models

Open **Settings → AI → Models**. It lists the models that are on, by what they are for.

![The AI settings with the models that are on. A search over the models of the provider is open beside Chat, with the price of each one](../images/ai-models.webp)

1. Choose the plus beside **Chat**, **Pictures**, **Voice**, **Decisions** or **Suggested words**, search and choose a model. The prices are in dollars per million tokens, for what the model reads and what it writes.
2. Turn on as many as you like for chat and pictures. The star makes one the default. In the chat you can switch.
3. Choose how much a chat model thinks. A click on its name shows which levels you can choose from in the chat.
4. Choose models [for hard and for simple work](#use-a-strong-and-a-cheap-model) if you like. Then **Save models**.

The choice counts for all your devices. No restart is needed.

| Kind | What it is for | What the model needs |
| --- | --- | --- |
| **Chat** | Answers, and all work with your notes | It can use tools. If it sees pictures too, you can ask about images and scanned pages. With a large context, long chats and notes stay whole |
| **Pictures** | [Makes and changes pictures](pictures.md) | It makes a picture from words. To change one, it also has to take a picture |
| **Voice** | Turns what you [dictate](../write/voice-notes.md) into text | It writes down speech, through `/audio/transcriptions`. If you mix languages, it has to keep each one instead of translating. With OpenRouter, one is on from the start |
| **Decisions** | Optional. Reranks semantic search results, checks whether cited quotes support their claims, auto-loads matching [skills](skills.md), and lets the assistant screen notes in bulk. Off without a model | A dedicated decision model for speed and calibrated probabilities, or any fast chat model (emulated automatically) |
| **Suggested words** | Shows [how a sentence could go on](../write/suggested-words.md) while you write. Off without a model | It answers in about half a second without thinking, follows instructions exactly, and uses the text below the caret. [See why](../write/suggested-words.md#what-the-model-needs) |

### Use a strong and a cheap model

One chat model is enough. With two or three, each does what it is best at. All of them have to be on below **Chat**, and each has its own thinking level.

| Role | What it does | What the model needs |
| --- | --- | --- |
| **Default** | Answers you and changes your notes | Tools, and care with long texts |
| **Advanced** | Gives advice when the work is difficult, or checks a conclusion. The assistant decides when to ask it. You can also say “ask the advanced model” | Tools, and strong reasoning. It can be slow |
| **Cheap** | Searches and reads for the assistant, names your chats and finds emoji | Tools, speed, and exact quotes from what it reads |

Without an advanced model, the assistant works alone. Without a cheap one, the default model does that work too.

When there is much to read, the assistant sends out up to eight **helpers** at once. They use the cheap model by default (stepping up to the default model for visual inspection of figures or harder extraction), search and read the web and your notes, and report back with quotes and sources or consistent structured fields. They can't change anything. This is faster and costs less.

## 4. Try it

Open a note, press <kbd>Ctrl/⌘</kbd> <kbd>J</kbd> and ask: “What is this note about?” Then see [what else the assistant can do](overview.md).

## Add web search

The assistant can open a web page that you give it without any setup. To configure **web search**, **scientific papers**, or **optional semantic vault search**, open **Settings → AI → Search**:

- **Web search provider:** choose **Off**, **Auto (AI provider)** (uses native web search on OpenRouter, OpenAI, Google AI Studio, or Anthropic when configured), **Brave Search**, **SearXNG** (supports `LOCAL_HOSTS`), **Tavily**, **Exa**, or **OpenRouter** (with custom engine and speed). Use **Test search** to verify credentials.
- **Environment overrides:** `AI_SEARCH_URL` (SearXNG) and `AI_SEARCH_API_KEY` (Brave) in `.env` take precedence over Settings. `AI_SEARCH_URL=off` turns all web and paper searching off.

### Search for papers

The assistant finds [scientific papers](research.md#work-with-papers) in [OpenAlex](https://openalex.org), with automatic fallbacks to direct arXiv lookup (HTML-first with automatic PDF fallback) and [Crossref](https://www.crossref.org). This works without keys for about 100 searches a day.

In **Settings → AI → Search**, you can turn paper search on or off, or add optional keys for **OpenAlex** (about 1,000 searches a day; also settable via `AI_PAPERS_API_KEY`) and **Semantic Scholar** (adds short summaries, influential citations, and fallback coverage). **Remove** beside a saved key deletes it. The key of a web search service goes when you choose another one.

### Vault search and semantic indexing

Notes and [PDF, Office, EPUB and Jupyter files](../organize/files-and-search.md#search) are indexed on your server with relevance ranking, so searching finds them without any AI configured. In **Settings → AI → Search**, you can optionally choose an embedding model from any configured cloud or local provider to show a **Related** section below keyword matches (loaded lazily when there are few/no matches or when you scroll to it). Indexing batches chunks across multiple files in each request. Embeddings are stored only in rebuildable server state, stay independent of your chat model, and re-index in the background when switched.

Before the text of your vault goes to a paid service, Settings says how much it is and about what that costs. The model that you had before goes on finding notes until the new index is complete.

After you change a note, Folio waits until you have stopped writing in it for half a minute, or for five minutes at most. Then it sends only the parts that changed. If you give a note another title, it sends the whole note, because the title belongs to what it means.

**Cancel** stops the indexing until you continue it or choose another model, and a restart of the server changes nothing about that. **Continue** and **Try again** go on with what is missing, while **Re-index** starts over, and uses what is stored until the new index is ready. After an error that can pass by itself, such as a lost connection, Folio also tries again without you. A text that the model refuses, for example because it is too long for it, is left out, and Settings says how many files are incomplete.

## Add other services

With [MCP servers](mcp-servers.md), the assistant can also use your issue tracker, your calendar and more.

## See what an answer costs

Open **Worked for …** above an answer. At the end of the list is what each model cost, and what the chat cost so far, with all versions of its messages. An answer that failed or that you stopped is not in this sum, although your provider charges for the work until then.

Folio takes the first price that it finds:

1. **What the provider says.** OpenRouter tells the exact amount.
2. **Your own price**, in dollars per million tokens. In **Settings → AI → Models**, a click on the name of a chat model shows the fields for it. Use this for a model that only you know by its name.
3. **The provider's list of models**, if it has prices.
4. **A public list**, [models.dev](https://models.dev), by the name of the model. So a proxy or a server of your own has prices too, as long as it uses the usual names.

A price from a list shows as “about”. When Folio doesn't know the price of something, the sum says “at least”. With a subscription, it is what the same work would cost with a key.

Your server downloads the public list at most once a day and sends nothing about you or your models. `AI_PRICE_LIST=off` turns that off.

## Limit how long the assistant works

A question can take hours. Folio stops the assistant only when it repeats itself again and again. Two settings are there for safety:

| Setting | Default | Meaning |
| --- | ---: | --- |
| `AI_MAX_CALLS` | 1000 | How often one question can call the provider, at most 10000 |
| `AI_MAX_OUTPUT_BYTES` | 1048576 | How much text one call can write, at most 4194304 |

They count for each run of an [automation](scheduled-tasks.md) too. A number that is not allowed turns AI off.

- Research with helpers needs hundreds of calls. The first versions of Folio had 32 and 64 in their example settings. If your `.env` still has such a number, delete the line.
- These are no limits for money. Set a budget with your provider for that.

## Turn it off

- **In the app:** **Settings → AI → Enable AI features**. This hides comments too, on all your devices. [Automations](scheduled-tasks.md#see-how-it-goes) still run on the server until you turn them off.
- **Everywhere:** remove `AI_BASE_URL` and `AI_PROVIDERS` from `.env` (and any providers added in **Settings → AI → Providers**) and start Folio again.

## If it doesn't work

| You see | Check |
| --- | --- |
| No models in the search | The address and the key. The server has to reach each provider's `/models` address |
| An error after each question | Whether the model can use tools, and whether you have credit |
| The whole answer at once, at the end | [Buffering in your proxy](../install/server.md#with-another-proxy) |
| Recordings get no text | Whether the model below **Voice** can write down speech. Many providers don't say which ones can |
| No chat at all | **Settings → AI → Enable AI features**, and that there is a model below **Chat** in **Settings → AI → Models** |
