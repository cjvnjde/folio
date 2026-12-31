---
title: What the AI can see
description: Which parts of your notes Folio sends to an AI provider, when it does, and how to keep notes away from it.
---

**Without a provider, nothing is sent.** With one, Folio sends something only when you ask: with a chat message, a comment, a recording, or a request for a picture or icon. Three things send something by themselves while they are on: a [scheduled task](scheduled-tasks.md) at each run, [suggested words](../write/suggested-words.md) whenever you pause while you write, and [semantic search](set-up.md#vault-search-and-semantic-indexing) when a note or file is new or has changed. None of them is on before you ask for it.

## What goes to the provider

| You… | The provider gets |
| --- | --- |
| Ask in the chat | Your message, the open note with its path, all earlier messages of this chat with their pictures or a [summary](chat.md#long-chats) of them, and what the assistant looks up or looked up before in other notes and in your other chats. Of a note over about 24 KB, only a part or its size goes along at first. The date, the time and whether you use light or dark mode go along too |
| Name a note or a file with `@` | Its name and size. The assistant reads it when it needs it. Of a ZIP, it gets the names of the files in it, and reads single ones |
| Name a folder with `@` | Its path, and the [project notes](projects.md) that hold there. The assistant looks into the folder when it needs to |
| Name another chat with `@` | Its name and address. The assistant reads its messages |
| Write in a chat or a comment, or run a scheduled task | Also your [instructions and what Folio remembers about you](memory.md) |
| Do that in a [project](projects.md), or in a note with instructions | Also the project notes of all folders around the note, and the [instructions of the note](projects.md#instructions-for-one-note). In a chat they go along once, and again after a change |
| Have [skills](skills.md) in scope, or invoke one with `/` | The names and descriptions of matching skills once per chat, plus the body of any skill you invoke with `/` or that the assistant loads |
| Start a [chat without a note](chat.md#chat-without-a-note) | Your message, once more by itself, to find a name for the chat. The assistant reads notes when it needs them |
| Start a [chat in a folder](projects.md#chat-in-a-folder) | The folder path, its project notes and those of folders around it, the paths and descriptions of up to 80 files in it (once, and again when they change), and your first message once more to find a name for the chat |
| Ask while another note is [open beside the chat](chat.md#work-on-several-notes-from-one-chat) | That note with its path, in place of the note that the chat belongs to |
| [Point to something](chat.md#point-to-something) in a note | The passage or the picture, and the note around it. The assistant can still look up more |
| Point to something in a file | The words, or the detail and the whole page or picture. Also the text of the file: all of it up to about 100 KB, or only what is around the place |
| Write while a [file is open](files.md) | Also the name of the file, the page of a PDF, and what is selected in it. The assistant reads the file when it needs it |
| Comment on text | The passage, the text around it and this conversation, and what you name with `@` as in the chat. The assistant can look up more |
| Comment on a picture | The picture, the note around it and this conversation. The assistant can look up more. If it changes the picture, the image model gets it too |
| Dictate into a note, the chat or a comment, or choose **Transcribe** | Only the sound. Not the note, and not the name of the file |
| Turn on a scheduled task | At each run: the prompt, the note that it writes to, and what the assistant looks up in other notes |
| Turn on [suggested words](../write/suggested-words.md) | Each time you pause: the title of the note and up to about 2,500 characters around the caret, without the properties |
| Choose a model for [semantic search](set-up.md#vault-search-and-semantic-indexing) | The text and the names of **all your notes** and of your PDF, Office, EPUB and Jupyter files, once, and later what is new or has changed. Also the words of a search, when you or the assistant look for related notes. What comes back is stored on your server |
| Generate a picture or icon in a note | Only your description |
| Ask for a picture in the chat | The image model gets a description that the assistant writes, and the picture that it changes |
| Ask for an emoji | Only the words that you typed |

> [!IMPORTANT]
> The assistant can search and read **your whole vault** to answer, and in the chat also your other chats. A mention or a selection helps it, but is no lock. Use a provider that you would trust with all your notes.

## Other places

- **Web search:** the search words go to the service that you chose in **Settings → AI → Search**: your SearXNG server, Brave, Tavily or Exa. With **Auto**, your AI provider searches itself. With OpenRouter, that is [Parallel](https://parallel.ai) or another search service behind it.
- **Papers:** the words of a search for papers go to [OpenAlex](https://openalex.org), or to [Crossref](https://www.crossref.org) when that can't answer. If you gave Folio a key for [Semantic Scholar](https://www.semanticscholar.org), they can go there too. arXiv and PubMed get the number of a paper that the assistant looks up or reads. All of them see the address of your server, but not that it is Folio.
- **Web pages:** your server opens them, not your browser. The page sees the address of your server, and none of your sign-ins. Folio also opens a page to check a [source](research.md#check-the-sources) that an answer names, and gets the icon of its site.
- **YouTube videos:** your server asks YouTube for the captions, without an account. YouTube sees the address of your server and which video it is.
- **[MCP servers](mcp-servers.md#what-the-server-sees)** that you added: when the assistant uses one, it gets what the model writes into a call, and that can be text from your notes. The provider gets the answers. With each chat message and each run of a task, it also gets the names of your servers and their tools, and what they are for.
- **Notifications**, if you [turn them on](chat.md#get-a-notification): they reach your device through the service of its browser, from Apple, Google, Microsoft or Mozilla. It can't read them, because your server encrypts them for your device. It sees when one comes, and the address of your server.
- **Prices of models:** your server downloads a public list from models.dev at most once a day, unless you [turn that off](set-up.md#see-what-an-answer-costs). It sends nothing about you or your models.
- **[Python sandbox](../install/docker.md#python-sandbox-for-data-analysis)**, if you enable it: scripts run locally in an isolated container with no internet or local-network access and no direct access to your notes. Folio copies only the files a run asks for (never files shared as link-only) and shows the exact code and output under **Worked for …**. Generated plots and outputs go back to your provider in that chat.

## What it can't do

- It can't change anything without a message or a comment from you. You can undo what it did, in the note or with the [version history](../organize/version-history.md).
- A [scheduled task](scheduled-tasks.md#what-a-run-can-change) works by itself, but writes only to the note or folder that you named, and only for a task that you asked for or turned on. You can undo that too.
- It can't run programs on your server, apart from isolated offline scripts when you enable the optional [Python sandbox](../install/docker.md#python-sandbox-for-data-analysis) (never in scheduled tasks).
- It can't use other services than the web and the MCP servers that you added. It changes things in a server without asking, and Folio can't undo that. If you want to be asked, turn off [Work without asking](mcp-servers.md#be-asked-first).
- It can't see your password, your keys or your settings, apart from your [instructions](memory.md).

## Keep notes away from AI

There is no setting for single notes. You can:

- Turn AI off in **Settings → AI** (applies on all your devices unless **Sync view and settings** is off there). Your scheduled tasks and semantic search still run on the server, so turn off [the tasks](scheduled-tasks.md#see-how-it-goes) too, and semantic search below the switch in **Search**.
- Not set up a provider, and use only [comments and notes](../write/first-note.md) without answers.
- Run a [model of your own](set-up.md#1-get-a-key), so that nothing leaves your machines.
- Keep your voice on your server: remove the model below **Voice** in **Settings → AI → Models**. You can still record into a note, without the text.
- Send nothing while you write: leave **Suggested words** in **Settings → AI → Models** without a model.
- Keep your notes out of semantic search: leave **Semantic search** in **Settings → AI → Search** off, or choose a model on your own machine. **Clear** deletes what is stored for a model.
- Give an outside [agent](../agents/connect.md#permissions) only one folder.

A chat keeps its own copy of the pictures that the assistant saw. When you delete a picture for good, delete the chat too.

How long a provider keeps your data is up to its terms. Read them before you send something private.
