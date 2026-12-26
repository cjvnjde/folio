# Folio

**A private notebook that you host yourself. Every note is a plain Markdown file, and it works offline on your phone and your computer.**

[Website](https://cjvnjde.github.io/folio/) · [Try the demo](https://cjvnjde.github.io/folio/demo/) · [Quick start](https://cjvnjde.github.io/folio/docs/start/quick-start/) · [Docs](https://cjvnjde.github.io/folio/docs/) · [Choose your setup](https://cjvnjde.github.io/folio/docs/start/choose-your-setup/)

![Demo of Folio: a note and its Markdown, writing, a flowchart, a canvas, a chart that follows its table, notes on a board, a voice note, AI that draws on a picture, the chat, a scheduled task and version history](docs/demo/demo.webp)

[Watch the demo in full quality](docs/demo/demo.mp4?raw=true) (MP4, 4 MB). Its AI answers come from a local test provider.

## What it does

- **Write on a finished page.** Tables, [flowcharts and sequence diagrams](docs/write/diagrams.md), [canvases](docs/write/canvases.md), equations, galleries, [voice notes](docs/write/voice-notes.md) and [charts](docs/write/charts.md), all in the note. One key shows the Markdown.
- **Keep your files.** A folder in Folio is a folder on your disk. Notes from [Obsidian](docs/install/import.md) work too.
- **Take it with you.** [Install it from the browser](docs/devices/install-as-an-app.md), write [without a connection](docs/devices/offline.md), and let Folio combine the changes of all your devices.
- **Find things again.** Links, backlinks, tags, search, [your notes as a table, a board or a calendar](docs/write/properties-and-views.md), and [every earlier version](docs/organize/version-history.md).
- **Use AI if you want to.** [Ask, edit and draw](docs/ai/chat.md) with a provider that you choose, [read a PDF together](docs/ai/files.md), let a prompt [run every morning](docs/ai/scheduled-tasks.md), or [connect Claude Code](docs/agents/connect.md) and other agents over MCP. Without a provider, nothing is sent to one.

| | |
| --- | --- |
| ![A flowchart open for editing in a note](docs/images/flowchart.webp) | ![A canvas with the plan of a weekend](docs/images/canvas.webp) |
| ![A table with a chart that follows it](docs/images/chart.webp) | ![A chat beside a note. The assistant has added a packing list](docs/images/chat.webp) |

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
