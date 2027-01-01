# Folio

**A private notebook that you host yourself. Every note is a plain Markdown file, and it works offline on your phone and your computer.**

[Website](https://cjvnjde.github.io/folio/) · [Try the demo](https://cjvnjde.github.io/folio/demo/) · [Quick start](https://cjvnjde.github.io/folio/docs/start/quick-start/) · [Docs](https://cjvnjde.github.io/folio/docs/) · [Choose your setup](https://cjvnjde.github.io/folio/docs/start/choose-your-setup/)

![Demo of Folio: a note and its Markdown, writing, suggested words, a flowchart, a canvas, notes on a board, dictation, a crop and drawing on a picture, AI that draws on one, the chat, a question about marked words and a picture, a question with choices, a paper, a project, research with sources, an automation and version history](docs/demo/demo.webp)

[Watch the demo in full quality](docs/demo/demo.mp4?raw=true) (MP4, 7 MB). Its AI answers come from a local test provider.

## What it does

- **Write on a finished page.** Tables, [flowcharts and sequence diagrams](docs/write/diagrams.md), [canvases](docs/write/canvases.md), [sheets](docs/write/sheets.md) that calculate, equations, galleries and [charts](docs/write/charts.md), all in the note. [Dictate](docs/write/voice-notes.md) instead of typing. One shortcut shows the Markdown.
- **Keep your files.** A folder in Folio is a folder on your disk. Notes from [Obsidian](docs/install/import.md) work too.
- **Take it with you.** [Install it from the browser](docs/devices/install-as-an-app.md), write [without a connection](docs/devices/offline.md), and let Folio combine the changes of all your devices.
- **Find things again.** Links, backlinks, tags, search, [your notes as a table, a board or a calendar](docs/write/properties-and-views.md), and [every earlier version](docs/organize/version-history.md).
- **Use AI if you want to.** [Ask and edit](docs/ai/chat.md) with a provider that you choose, [research with sources that you can check](docs/ai/research.md), [read a paper together](docs/ai/files.md), and give a [project](docs/ai/projects.md) its goal and rules only once. Let a prompt [run every morning](docs/ai/scheduled-tasks.md), or [connect Claude Code](docs/agents/connect.md) and other agents over MCP. Without a provider, nothing is sent to one.

| | |
| --- | --- |
| ![A flowchart open for editing in a note](docs/images/flowchart.webp) | ![A canvas with the plan of a weekend](docs/images/canvas.webp) |
| ![A PDF over a note, with a chat about it](docs/images/pdf-chat.webp) | ![An answer that compares three papers, with the words of one source in a card](docs/images/research.webp) |

<p align="center">
  <img src="docs/images/phone-note.webp" alt="A note with a picture and a checklist on a phone" width="24%">
  <img src="docs/images/phone-files.webp" alt="The folders over a note on a phone" width="24%">
  <img src="docs/images/phone-comments.webp" alt="Comments in a panel over a note on a phone" width="24%">
  <img src="docs/images/phone-chat.webp" alt="The chat in a panel over a note on a phone" width="24%">
</p>

## Run it

You need Docker with Compose, Git and Bash.

```bash
git clone https://github.com/cjvnjde/folio.git
cd folio
docker build -t folio .
```

Choose a password, and write the settings to `.env`:

```bash
umask 077
read -rsp 'Choose a password (at least 12 characters): ' pass; echo
hash=$(printf %s "$pass" | docker run --rm -i folio hash-password)
cat > .env <<END
COMPOSE_FILE=compose.yaml:compose.local.yaml
APP_ORIGIN=http://127.0.0.1:8080
OWNER_PASSWORD_HASH='$hash'
END
unset pass hash
docker compose up -d --build
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080).

| Next | Guide |
| --- | --- |
| Use it on your phone and other computers | [Docker on a server](docs/install/server.md) · [Dokploy](docs/install/dokploy.md) |
| Run it without Docker | [Without Docker](docs/install/without-docker.md) |
| Turn on AI, agents or Git | [Choose your setup](docs/start/choose-your-setup.md) · [All settings](docs/reference/settings.md) |
| Not lose anything | [Back up and restore](docs/maintain/back-up.md) |

## Work on Folio

One Go program serves the React and CodeMirror app and watches the files. Start with the [developer docs](contributing/README.md). AI agents start with [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE) © 2026 Vitalij Nykyforenko
