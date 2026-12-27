# User docs and website

The website has a landing page and the user docs. It is made of static files, and there is no server behind it. The pages of the docs are also built into Folio, where [an AI reads them](tools.md#the-user-docs) to answer questions of the owner.

| Part | Where |
| --- | --- |
| The pages of the docs, plain Markdown | [docs/](../docs/index.md) |
| Their pictures, each in light and dark | `docs/images/` |
| The landing page, the look and the settings, made with [Astro](https://docs.astro.build) and [Starlight](https://starlight.astro.build) | [site/](../site/) |
| The order of the pages | [sidebar.mjs](../site/src/sidebar.mjs) |
| The [demo](#the-demo): the app with sample notes, without a server | [web/src/demo/](../web/src/demo/), [vite.demo.ts](../web/vite.demo.ts) |
| The tool that takes the pictures and films the video | [scripts/screenshots/](../scripts/screenshots/) |
| Building and publishing on GitHub Pages | [site.yml](../.github/workflows/site.yml), only when `docs/`, `site/`, `web/` or `scripts/screenshots/` changes on `main` |

## When Folio changes, the docs change with it

A change that an owner can see is ready when its page is right again. Do it in the same commit:

| You changed… | Update |
| --- | --- |
| A setting of the server | [reference/settings.md](../docs/reference/settings.md), and [start/choose-your-setup.md](../docs/start/choose-your-setup.md) if it turns something on |
| A choice in **Settings** | The [last table](../docs/reference/settings.md#settings-in-the-app) of the same page, which also says on which devices it counts |
| `compose.yaml`, the `Dockerfile` or an admin command | [install/](../docs/install/docker.md) and [maintain/](../docs/maintain/back-up.md) |
| A block, Markdown syntax or a tool of the editor | Its page in [write/](../docs/write/formatting.md) |
| Files, search, history or a shortcut | [organize/](../docs/organize/files-and-search.md) |
| The phone layout, the installed app or sync | [devices/](../docs/devices/phone.md) |
| The assistant, comments or what goes to a provider | [ai/](../docs/ai/chat.md), above all [ai/privacy.md](../docs/ai/privacy.md). Something new that it can do also belongs in [ai/overview.md](../docs/ai/overview.md) |
| A tool or a scope of MCP | [agents/tools.md](../docs/agents/tools.md) and [agents/connect.md](../docs/agents/connect.md#permissions) |
| A limit | [reference/limits.md](../docs/reference/limits.md) |
| A label that a page mentions | Search `docs/` for its old text |
| How something looks in a picture | [Take the picture again](#pictures) |

For something new, add a section to the page where people would look for it. Add a page only for a topic of its own, and put it into [sidebar.mjs](../site/src/sidebar.mjs). When a page gets long, shorten or split it before you add more. The [landing page](../site/src/pages/index.astro) stays short: a large feature gets one sentence and a picture there, and all else is in the docs.

## Write a page

```markdown
---
title: Tables
description: One sentence with the words that people search for. Search engines show it, and an AI chooses the page by it.
---
```

- **Say what someone can do**, then how. Start with the easiest way.
- **Short sentences and plain words.** No internal names, no promises, no marketing.
- **One idea in each paragraph.** Use a table for “if you want this, do that”, and steps for an order.
- **Copy labels exactly** from the app, in bold.
- **Link to other pages** by their file, such as `../write/tables.md#make-a-chart`. That works on GitHub too. The build fails if a link leads nowhere.
- **Notes** are quotes with `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]`, without a title of their own.
- **Pictures** are `![What it shows](../images/table.webp)`. If there is a `table.dark.webp` too, the page takes the right one by itself.
- **Technical details** belong in `contributing/`, not here.

See your page:

```bash
npm ci --prefix site
npm run dev --prefix site
```

Open the address that it prints. The search works only in the built site: `npm run build --prefix site`, then `npm run preview --prefix site`.

## Pictures

One command builds Folio, starts it with a sample vault and takes the pictures. It needs a Mac with Xcode's command line tools, because the window is one of WebKit. It uses no browser of yours, no real notes and no AI provider: the answers come from a small server in the script.

```bash
./scripts/screenshots/run.sh              # all
./scripts/screenshots/run.sh table chat   # only these
```

Look at each new picture before you commit it, in light and dark.

| File | What it has |
| --- | --- |
| [shots.mjs](../scripts/screenshots/shots.mjs) | One function for each picture: what to click and what part to show |
| [vault.mjs](../scripts/screenshots/vault.mjs) | The sample notes, which [the demo](#the-demo) has too. Sets such as `thesis` are only in the pictures that ask for them with `more` |
| [provider.mjs](../scripts/screenshots/provider.mjs), [tracker.mjs](../scripts/screenshots/tracker.mjs) | The answers of the sample AI with the steps that it takes, and an MCP server for it |
| [app.mjs](../scripts/screenshots/app.mjs) | Folio with this vault and this AI |
| [take.mjs](../scripts/screenshots/take.mjs) | Takes each picture, in light and dark |
| [rig.mjs](../scripts/screenshots/rig.mjs), [window/](../scripts/screenshots/window/) | The mouse, the keyboard and the window |

The pictures of a phone, `phone-*.webp`, and the social preview in `site/public/preview.png` are made by hand. Those of the phone show the sample notes in the iPhone simulator, in dark mode and 780 pixels wide.

### The video

The same command films the video for the README and the landing page, in about four minutes.

```bash
./scripts/screenshots/run.sh video              # all, into docs/demo/
./scripts/screenshots/run.sh video board chat   # only these scenes, into a temporary folder
```

[video.mjs](../scripts/screenshots/video.mjs) has the scenes: the line at the top, what to prepare, and what to show. It uses the same notes and answers as the pictures. Each run makes three files:

| File | Where it is shown |
| --- | --- |
| `demo.mp4` | On the landing page, and behind the link in the README |
| `poster.webp` | On the landing page, until the video plays |
| `demo.webp` | In the README, because GitHub doesn't play a video there. [animation.mjs](../scripts/screenshots/animation.mjs) makes it |

Watch the whole video before you commit it. If its size or scenes change, change the text about it in the README and on the landing page too.

## The demo

[The demo](https://cjvnjde.github.io/folio/demo/) is the real app, so a change to the editor is in it without more work. Only the server is missing: [server.ts](../web/src/demo/server.ts) has the vault in the memory of the page and answers the requests to `/api`. Nothing is stored or sent, and a reload starts again.

- **Its notes** are those of the pictures, and [Welcome.md](../web/src/demo/Welcome.md), which it opens with. The dates in them move to the month of the visit.
- **What needs a real server** is hidden where `demo` of [lib/demo.ts](../web/src/lib/demo.ts) is true: AI and comments, the ZIP download, signing out. Do the same for a new feature like that.
- **A new request of the browser API** gets a 404 in the demo. If the editor needs it, add it to `answer` in `server.ts`.
- **A page has its address in the query**, `?n=trip-board-gqq619`, because GitHub Pages can't answer `/n/…`.

To work on it, run this and open `/folio/demo/` at the address that it prints:

```bash
npm ci --prefix web
npm run demo:dev --prefix web
```

`npm run demo --prefix web` builds it into `site/public/demo/`, which Git ignores. The next build of the website takes it along. Without it, the button on the landing page leads nowhere.

## The website

- The look comes from the app: [theme.css](../site/src/styles/theme.css) has the same colors, corners and motion as [style.css](../web/src/style.css). Change both together.
- [site/src/markdown/](../site/src/markdown/) turns the Markdown of GitHub into pages: callouts, links between files, and pictures with a dark twin.
- Links to files outside of `docs/` lead to GitHub.
