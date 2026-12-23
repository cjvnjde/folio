# Folio documentation

Folio is a private Markdown workspace for one owner across multiple devices. The files are ordinary Markdown and attachments. You can use the editor without an AI provider, external agent or Git remote.

**First visit:** [Build locally](../README.md#run-locally) or [start with Docker](operations.md#docker-on-a-local-machine) → [write your first note](guide.md#start-with-a-note-or-bring-your-own) → [prepare a trusted device](sync.md#before-going-offline) → [back up the whole volume](git.md#full-backup-and-restore).

## Find a task

| I want to… | Go to |
| --- | --- |
| Write, organize or find notes | [User guide](guide.md) · [Shortcuts](guide.md#keyboard-map) · [Links and blocks](guide.md#links-headings-and-blocks) · [Attachments](guide.md#attachments-and-embeds) |
| Comment or ask for a rewrite | [Passage and page actions](guide.md#discuss-a-passage-or-ask-ai) · [Review and undo](ai.md#review-apply-and-undo) · [What the provider sees](ai.md#what-leaves-the-note) |
| Work offline or understand merged edits | [Automatic offline downloads](sync.md#before-going-offline) · [Save timing](sync.md#save-and-sync-timing) · [Merge rules](sync.md#how-the-server-combines-notes) |
| Recover a draft, file or lost server | [Export pending work](sync.md#recover-your-work) · [Restore a revision](guide.md#compare-and-recover-versions) · [Restore a volume](git.md#full-backup-and-restore) |
| Install or maintain Folio | [Operations](operations.md) · [Dokploy](operations.md#dokploy-and-reverse-proxies) · [Settings and defaults](operations.md#configuration-reference) · [Import a vault](operations.md#import-an-existing-vault) · [Troubleshooting](operations.md#upgrades-and-incident-response) |
| Protect access and private data | [Security and privacy](security.md) · [Reset the owner password](operations.md#reset-access) · [Respond to exposure](security.md#if-access-is-lost-or-exposed) |
| Configure an optional integration | [AI provider](ai.md#configure-an-openai-compatible-provider) · [MCP agents](mcp.md) · [Git checkpoints and replication](git.md) |
| Build a client or change Folio | [Monorepo and development](architecture.md) · [HTTP API and Python example](api.md) · [AI protocol](ai.md#folio-http-protocol) · [Tools for AI](tools.md) · [MCP tools](mcp.md#tool-contract) |
| Compare the design with current behavior | [Implementation coverage and limits](coverage.md) · [Original build specification](specification.md) |

## Which copy is safe?

| Signal | What it establishes | What it does not establish |
| --- | --- | --- |
| Saved on device | A local change is queued. Only trusted browsers use persistent private storage. | The server has the change. |
| Synced (cloud tooltip) | The browser completed a server exchange with no pending work. | A second device has refreshed or a backup exists. |
| Git checkpoint | Eligible server files were recorded together locally. | A remote has the commit or private chat and recovery history were saved in Git. |
| Successful replication | The approved branch was replicated. | A full installation can be restored from the branch. |
| Full-volume backup | A consistent snapshot includes server files, SQLite and recovery data. | Unsent browser drafts, externally mounted secrets or deployment settings are included. |

**If work is missing, keep the original tab and profile.** Export pending changes before clearing storage, signing into another vault or replacing a device. For disk failure, preserve the entire volume, including SQLite sidecars and hidden directories.
