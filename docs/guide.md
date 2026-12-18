# Writing in Folio

Folio is a single-owner workspace. A **vault** is a directory of Markdown notes, folders and attachments. Sign in with the owner password. You don't need an AI provider, Git remote or offline cache to start writing.

## Start with a note or bring your own

1. In an empty vault, choose **New folder**, enter `Projects`, and choose **Create**. Empty folders are allowed.
2. Open that folder's **Actions** menu and choose **New note**. Enter `Launch`, check **Folder**, and choose **Create**. Folio adds `.md` and hides that suffix in the tree.
3. Type `# Release checklist`, a blank line, then `- [ ] Test the installer`. Move the cursor away and click the checkbox. This changes the Markdown itself. The first heading need not match the filename; renaming one doesn't change the other.
4. Wait for **Synced** before closing the tab. Edits save automatically. Click the save status or use **Settings → Sync now** to try immediately. **Saved on device** is not a server acknowledgement.

To import individual files, use **Upload files** in the sidebar for the vault root, the same action on a folder, or drop files from your computer onto a folder. A `.md` file becomes a note; other files become attachments. Notes must be valid UTF-8 and at most **4 MiB**. The server's upload limit also applies (default **64 MiB** per file). Uploads use available names such as `Launch (2).md` rather than overwriting files. An identical attachment at the same path can be reused.

For a whole directory, have the operator put its contents in `DATA_DIR/vault/` with the server stopped, preserving relative paths, then start Folio. Oversized or invalid UTF-8 Markdown files on disk stay outside the editor index. Keep credentials and unrelated private files out of the vault. See [operations](operations.md) and [Git import and backup precautions](git.md).

## Organize and navigate

**Toggle sidebar** opens the file tree. Folders sort first, then files in natural name order. Click a folder to expand or collapse it, or a file to open it. Use **Collapse all**, **Reveal active file**, a folder breadcrumb, or **More actions → Reveal in tree** to get oriented. The browser's Back and Forward buttons navigate opened files and heading links. Folio remembers the last file and scroll positions in this browser.

Right-click a row or use its **Actions** button:

- **Rename** edits the name in place. Press Enter to accept or Escape to cancel. You can also click the current filename in the header. Use a visible name without a leading dot, slashes, colon or control characters. Names must be unique in their folder. Use the folder picker rather than typing a path in **Name**.
- **Move to…** lets you choose a folder or **Vault root**. Alternatively, drag within the tree. Hover to expand a folder; drop on a file to use its parent, or on empty tree space for the root. A folder cannot move into itself or its descendants.
- **Duplicate** makes a sibling such as `Launch copy.md`. Folder copies include children and can be partial if interrupted. Copying a note creates a new note from its text, not a second copy of its history or discussions.
- **Copy link** copies a signed-in browser URL of the form `/n/{id}` for a file. It survives a rename and doesn't grant access. For a particular heading, jump there from **Outline** and copy the resulting URL from the address bar.
- **Download original** saves a file. For the current note, **More actions → Download Markdown** saves the editor text, not a bundle with its attachments or comments.
- **Move to trash** asks for confirmation and includes folder contents. Open **Trash** at the foot of the sidebar and choose **Restore** next to the path. If a deleted file is still open, use **Restore from trash**. For another unavailable file, try **Show parent folder** or **Open file**.

### Find a file, a phrase or a reference

| Use | What it searches |
| --- | --- |
| Sidebar **Quick open** | Fuzzy filename and path matching for notes and attachments, not folders. Check the path when names repeat. |
| Sidebar **Search vault** | A literal, case-insensitive phrase in Markdown source, optionally limited to a folder and its descendants. Shows the first match per note with an excerpt. The server accepts up to 4,096 bytes of query text. |
| **More actions → Find in note** | The current source, including syntax hidden by Live Preview. Use **next**, **previous**, **match case**, **regexp**, **by word**, **replace** or **replace all**. |
| **More actions → Outline** | Headings in this note, including underlined headings. Choose one to jump to it. |
| **More actions → Backlinks** | Incoming references with source paths and excerpts. Choose one to open the referring passage. This isn't a search for plain mentions. |

In either sidebar finder, use Up/Down and Enter or click a result. A vault search opens the note with the match selected. Use **Find in note** for later occurrences. Offline, search and backlinks depend on cached note text. **Partial results · Only cached notes were searched.** means a miss isn't conclusive. Backlinks can also be incomplete without a warning.

### Keyboard map

**Mod** means ⌘ on macOS and Ctrl elsewhere. Use workspace shortcuts outside dialogs and form fields; editor shortcuts need focus in the note. If the browser or OS takes a shortcut, use the corresponding control.

| Keys | Action |
| --- | --- |
| Mod+O / Mod+Shift+F | **Quick open** / **Search vault** |
| Mod+F | **Find in note** |
| F3 or Mod+G; add Shift for previous | Next or previous match in the note |
| Mod+Alt+G | Go to a line in the editor |
| Mod+E | Switch **Live Preview** / **Source** in the header |
| Mod+click or Mod+Enter with the caret on a link | Follow the link; in Live Preview you can also place the caret in it and choose **Open** |
| Mod+Shift+V | Paste text without the rich-text conversion |
| Tab / Shift+Tab | Indent / outdent lines; Tab or Enter accepts an active completion |
| Mod+Z / Mod+Shift+Z | Undo / redo in the current editor |
| Mod+Alt+M | **Comment** on selected text |
| Mod+J | Focus the page composer with the current selection, if any; also **More actions → Ask about page** |
| Mod+S | Attempt to save and sync, not a Git checkpoint |
| Escape | Dismiss the current menu, drawer or panel, or collapse the composer and return to the editor |

With a **tree row focused**, Up/Down move between visible rows, Home/End go to the ends, and typing a name prefix jumps to a matching row. Right expands or moves to the first child; Left collapses or moves to the parent. Enter or Space opens a file or toggles a folder. Use Shift+F10 or the context-menu key for **Actions**, F2 for **Rename**, and Delete for the trash confirmation.

## Write and preview Markdown

**Live Preview** and **Source** edit the same text. Live Preview hides inactive delimiters. Move the caret into a span or select across it to see the syntax; move away to see the result. For a rendered block use **Show source**, or **Edit source** on a code fence. **Source** shows the Markdown with line numbers throughout. Switching modes doesn't convert the note.

Try this in `Projects/Launch.md`:

````markdown
---
status: draft
---
# Release checklist

**Build** the *package*, ~~skip~~ ==run== the tests and check `version`.[^1]

- [x] Build locally
- [ ] Test the installer
  - Check the signature

> [!NOTE] Packaging
> Keep the previous build. ^rollback

| Platform | Result |
| --- | --- |
| Linux | Pending |

The estimate is $n^2$.

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$

```mermaid
flowchart LR
  Build --> Test --> Publish
```

[^1]: Compare with the previous release.

%%This annotation is part of the file.%%
````

- Use `#` through `######` for headings, `---` between paragraphs for a rule, `>` for a quote, and `> [!NOTE]` for callout styling. At the very start of a file, `---` followed by a YAML key or comment opens frontmatter; close it with `---` or `...`.
- Use numbered or bulleted lists. Enter continues a list; Tab and Shift+Tab adjust indentation. Task boxes toggle `[ ]` and `[x]`. Click a footnote marker to jump to its `[^1]:` definition.
- Backslash-escape punctuation to keep it literal. Use backticks for inline code and a fenced block with a language name for highlighted code. `%%…%%` and HTML comments collapse to dots in preview. **They are still in the note**, unlike passage discussions.
- Pasting prefers Markdown clipboard content, then converts cleaned rich HTML to Markdown. HTML over 500,000 UTF-16 units skips conversion. For literal text use Mod+Shift+V. Clipboard files are handled as uploads.

### Links, headings and blocks

Type `[[` to look up a note or attachment. Type `#` **inside the brackets** after a unique note target, or immediately after `[[` for this note, to suggest headings and block IDs. Accept with Enter or Tab. Add `|label` before `]]` to change the display text, not the target.

From `Projects/Review.md`, with the example note above:

| Write | Destination |
| --- | --- |
| `[[Projects/Launch\|checklist]]` | `Projects/Launch.md`, displayed as “checklist” |
| `[[./Launch#release-checklist]]` | The sibling note's heading |
| `[[#Next steps]]` | A heading in the current note |
| `[[Projects/Launch#^rollback]]` | The line ending in ` ^rollback` |
| `[Checklist](Launch.md#release-checklist)` | Relative Markdown link to the same section |
| `[Index](/Index.md)` or `[Index](../Index.md)` | `Index.md` at the vault root |

Reference-style links such as `[Checklist][release]` with a separate `[release]: Launch.md` definition also work. HTTP(S) and `mailto:` links open outside the vault. Use forward slashes, exact filename case and `%20` for spaces in Markdown paths. Don't encode path separators. A heading can be addressed by title or a lowercase slug with punctuation removed and whitespace replaced by hyphens. Repeated slugs get `-1`, `-2`, and so on. Give blocks distinct IDs using letters, digits, `_` or `-` after `^` at the end of a line.

**Which `Launch` opens?** Markdown paths start beside the source file unless prefixed with `/`. Wiki paths start at the vault root unless prefixed with `./` or `../`. Folio tries the exact path, then adds `.md`. For a short `[[Launch]]`, a root match wins **even over a sibling**. Next comes a sibling, then a vault-wide filename match. Multiple remaining matches open **Choose a destination**. Use the full path to make the choice permanent.

A missing file can offer **Create linked note?** Check the proposed path before accepting: a bare missing name creates beside the source, while a wiki name with a slash is built from the root in the creation dialog. For missing relative wiki targets, create the file in the tree if the proposed location isn't right. A missing heading or block in an existing note doesn't create one. On server-accepted moves and renames, Folio adjusts recognized links that previously resolved, including relative paths inside moved notes. Don't rely on rewriting ambiguous names, code samples or plain text.

## Attachments and embeds

- **Paste or drop a file from your computer into the editor** to upload it and insert a relative Markdown path. Image, audio and video MIME types get `!` embeds; other files get ordinary links. Edit the bracketed text for meaningful alt text. By default `Projects/Launch.md` uses `Projects/assets/`. **Settings → Attachment folder** also offers **Vault root · assets/** or an existing folder. Changing this setting doesn't move old files.
- **Drag from the tree into the editor** to reference an existing file without uploading it. PNG, JPEG, WebP, GIF and SVG get wiki embeds; other files get wiki links. Add `!` to embed instead. Removing a link doesn't trash its target.
- **Embed a note** with `![[Projects/Launch]]`, a section with `![[Projects/Launch#release-checklist]]`, or a block with `![[Projects/Launch#^rollback]]`. A section includes subheadings up to the next heading of equal or higher rank. The preview is read-only. Use **Open original** to edit the target, **Show source** to edit the embed, or **Choose** / **Resolve** for ambiguous or missing targets.
- **Embed media** with `![Build output](assets/build.png)`, `![[Projects/assets/build.png|480]]` for a width in pixels, or `![[Projects/assets/manual.pdf]]`. Use **Previous page** and **Next page** for PDFs. Audio and video use browser controls and depend on codec support. Open a file in the tree for its path, size and **Download original**; unsupported types are still downloadable.

### What previews can display

Previews load as you scroll. Math uses strict KaTeX, and `mermaid` fences have **Expand diagram** / **Fit diagram** controls. Safe HTML such as `<details><summary>Notes</summary>Text</details>`, tables, `<kbd>`, `<mark>`, `<sup>` and `<sub>` can display. Scripts, forms, frames, executable attributes and arbitrary styles aren't active in the preview. Sanitized SVG may look different from the original. These display restrictions don't sanitize the underlying file or a download.

Remote images are blocked by default. In **Settings → Remote images**, enter a trusted external HTTPS origin and choose **Allow**. Permission covers the entire origin, not just one image or path. The remote host can see your IP address. Use **Remove origin** to withdraw permission. Prefer local attachments for offline use.

If a preview fails, switch to source to fix the syntax or split a large block. Preview limits are separate from file and upload limits. Text counts below are UTF-16 units, not bytes.

| Preview | Limit or fallback |
| --- | --- |
| Math / Mermaid | 4,096 per formula; 24,000 per diagram, 300 nodes, 400 edges, depth 32 |
| Table or HTML / ordinary fenced code | 64,000 per table or HTML block; code bodies of 100,000 or more stay inline as source |
| Embed / embedded note | 8,192 for embed syntax; 128,000 for the **whole target note**, even for one section |
| Nested content | Per rendered block: up to 12 embedded notes, 24 media items and 64 formulas or diagrams. Four nested note levels below the current note; cycles and exhausted note limits show an open link. |
| Renderer | Worker jobs time out after 5 seconds and reject output over 524,288 units. Complex markup can hit additional safety limits. |
| Local images / PDF | PNG, JPEG, GIF, WebP and AVIF up to 32 MiB; SVG up to 768 KiB with complexity checks; PDF up to 64 MiB, 15 seconds to load and 12 seconds per page. |

## Discuss a passage or ask AI

Select text and choose **Comment** to start a private thread. Enter submits; Shift+Enter adds a line. Click a highlighted passage or its gutter marker to reopen it. Click the quote to jump back. Use **Reply**, **Resolve** and **Reopen** to keep the discussion without leaving it active. In **Comments**, filter by **Open**, **Resolved** or **Detached**. If Folio can't locate a passage reliably, open its detached thread, choose **Reattach**, select the correct text and choose **Reattach here**.

**Private** means posting a comment doesn't call AI. Passage threads are stored separately from Markdown but travel with [Git checkpoints and pushes](git.md). Sending a later AI question in the thread can disclose the passage and discussion to the provider.

For optional AI, check **Settings → Assistant** for the model and destination. Turn on **Preview AI edits before applying** if you want to approve changes first; otherwise validated edits can apply directly.

- **Passage:** select text and choose **Ask AI** for a question or **Edit selection** for a change. In a saved thread the edit action is **Apply with AI**.
- **Page:** use the bottom composer or **Ask about page**. Check the selection chip or **Whole page**, choose **Ask** or **Edit**, and use **Attach vault file** or type `@` to add context. Review the conversation and attachments before **Send to AI**. Enter sends when not choosing a suggestion; Shift+Enter adds a line. **Stop** cancels an in-progress request.
- **Review:** Ask doesn't edit the note. Use **Create note from answer** to save a response separately. For edits, inspect **Show changes**, then **Apply changes** for a proposal or **Undo** after an edit. If the target changed, review it before **Recalculate with current text…**. Page chat has its own **Page chat history**, **New conversation** and **Clear page chat history** controls, separate from passage threads.

See [AI and data sharing](ai.md) for request scope, provider requirements, edit checks and recovery.

## Settings, mobile and offline work

Open **Settings** from the sidebar or **More actions**. **Theme** offers **System**, **Light** and **Dark**. Choose **Full width** in Settings or toggle **Full width** / **Readable width** in **More actions**. Preferences are local to this browser and vault. On desktop, drag the sidebar separator or focus it and use Left/Right to resize it. At 760 px or narrower the tree becomes a drawer and document details a bottom sheet. Tap outside to dismiss. Folder breadcrumbs hide on small screens; use **Reveal in tree**. The preview switch may show only its icon.

On a private device, select **Trust this browser for offline work** at sign-in or **Settings → This browser → Trust this browser**. While online, choose **Pin attachment folders** if needed, then **Make vault available offline** and wait for the download to finish. On an untrusted browser pending work lives in memory only. On a trusted browser the cache is **not encrypted**; clearing site data or browser eviction can lose unsent work.

If sync stalls, keep the tab open, check the status, sign in again if requested and try **Sync now**. Use **Export pending work** before risking a reload, profile change or clearing storage. Once synced, **Sign out & forget** removes this device's local vault cache. **Revoke all sessions** cannot erase a disconnected browser's copy. See [sync and recovery](sync.md) for offline preparation, save states and conflicting edits.

## Compare and recover versions

1. Open the file online and choose **More actions → Version history**, or follow **Review automatic merge** in a merge notice.
2. Choose a timestamp. Check its source, actor, recorded path and merge information. **Older versions** loads more. For notes the comparison runs from the current text to the selected version: deletions would go away and additions would come back. Attachments don't have a text diff.
3. If offered, toggle **Review automatic merge · alternative** to compare the competing text. Keep the note open to restore that alternative. Download the current text first if you want a separate copy.
4. Choose **Restore as new version** to make the selected content current without rolling back the whole vault. Wait for **Synced**.

File revisions are separate from the grouped **Recent checkpoints** in Settings. **Checkpoint now** asks Git to record accepted changes, not to upload browser drafts. Before **Confirm and push**, inspect **Review tracked paths** and the entire branch history. See [Git and full-volume recovery](git.md) for remote replication and backups.
