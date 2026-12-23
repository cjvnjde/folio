# Tools for AI

**One set of tools for every AI.** The [assistant](ai-protocol.md) in the app and the agents that connect over [MCP](mcp.md) use the same tools, with the same names, descriptions, arguments and results. What one can do, the other can do too. Both also get the same explanation of what Folio adds to Markdown.

The tools are in [internal/tools](../internal/tools/). `Shared` in [tools.go](../internal/tools/tools.go) lists them in the order that a model sees. [Find and read](../docs/agents/tools.md#find-and-read) and [Change files and discussions](../docs/agents/tools.md#change-notes-and-files) describe each one.

## What differs

Only the place where a change happens. A tool describes a change as an operation of the vault and hands it to `Changes` in [change.go](../internal/tools/change.go). Each side has its own implementation of that interface:

| | Assistant | MCP |
| --- | --- | --- |
| Code | [ai/changes.go](../internal/ai/changes.go) | [bridge/change.go](../internal/bridge/change.go) |
| A change | Is kept until the run is over. Then the owner's browser makes it. | Is saved in the vault at once. |
| The open note | Its text in the editor, including what is not saved yet. | Its saved text. |
| Undo | In the editor, or in the version history. | In the version history. |
| Later calls | See the vault with the changes of the run so far: [ai/staged.go](../internal/ai/staged.go). | See the vault. |
| Repeated calls | Don't happen. | Return the first result, by `idempotencyKey`. |
| What may be changed | A selection limits the changes of the open note. | The scopes and the folder of the grant. |
| Canvases | The page that started the run draws them. | Any browser that has Folio open draws them. |

The server never lets the assistant write. That is why its changes take this way.

## Exceptions

These are all of them. A test in [cmd/workspace](../cmd/workspace/tools_test.go) compares what both sides offer and fails for any other difference.

| Only for | What | Why |
| --- | --- | --- |
| MCP | `guide` | The assistant has this text in its instructions. MCP clients cut long instructions, so an agent asks for it. |
| MCP | `upload_asset`, `import_asset` | They bring in files from the agent's machine. The assistant has none, and the owner uploads files in the chat. `import_asset` is part of the local client. |
| MCP | `clear_trash`, `git_status`, `git_sync` | They are about the whole vault, can't be undone or leave the server. Each needs a grant of its own, and the owner has a button for them. |
| MCP | The arguments `expectedRevision` and `idempotencyKey` of tools that change something | They protect a change that is saved at once against edits by others and lost answers. |
| Assistant | `resize_block` | The sizes of tables and pictures are kept in the browser, not in the vault. |
| Assistant | The argument `finalReply` of tools that change something | It ends the turn with the last change and saves a call to the provider. |

A few limits differ too. The assistant gets shorter results, because all of them share the budget of a run. In a reply to a comment it has only the tools that can change the passage or a canvas in it. `web_search` is there on both sides once a [search service](../docs/ai/set-up.md#add-web-search) is configured.

## Add or change a tool

1. Write it in the file of its topic in [internal/tools](../internal/tools/) with `Define`. The struct of its arguments is the schema: a `jsonschema` tag describes a field, and `omitempty` makes it optional.
2. Read through `Call.Files`, and change something only through `Call.Changes`. Then the tool works on both sides. Never call the vault store directly.
3. Return a `problem` for a mistake that the model can correct, with a message that says how. Any other error is a fault of the server.
4. Add it to `Shared`, with a test beside it.
5. If it needs a new kind of change, add that to [bridge/change.go](../internal/bridge/change.go) and [ai/changes.go](../internal/ai/changes.go), and to [assistant/workspace.ts](../web/src/assistant/workspace.ts), which makes it in the browser.
6. Describe it in the user docs, in [Tools for agents](../docs/agents/tools.md). Agents outside of this repository depend on names and fields, so change those only for a good reason.

A tool belongs to one side alone only when the other one can't have it. Then define it there, add it to the table above and to the list in the test.

New syntax for notes goes into [guide.go](../internal/tools/guide.go), so that both sides learn it.
