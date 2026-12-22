# Security and privacy

Folio is for **one owner**. Anyone with a valid owner session can read and change the entire vault, including trash, history and private page chat. There are no per-note sharing links or read-only browser accounts. A copied `/n/…` URL identifies a file, not a permission. For a restricted programmatic client use a dedicated [MCP grant](mcp.md).

Use a dedicated HTTPS origin, a long unique password, a private volume and encrypted backups. A server administrator, a process with volume access or someone controlling a trusted browser profile can read the data. Folio does not provide end-to-end encryption, an encrypted vault or a separate offline unlock password.

## What is stored and where it can go

| Data | Who can see it and when |
| --- | --- |
| Markdown, attachments and paths | The owner, server, trusted caches and permitted tools. Git checkpoints include eligible files and their historical versions. A private remote gets that history only after remote configuration and approval. |
| Comments, quotes and inline AI replies | In portable `.workspace/threads/` metadata. They can travel to Git and scoped tools. Comments and replies automatically call the configured model when available. Page chat can request discussions on that page. |
| Page chat | Successful prompts, referenced passages and replies stay in private SQLite history and potentially in a trusted browser. Starting a new chat retains earlier conversations. Files uploaded for chat are ordinary vault files and may travel to Git. Sending an attachment shares its path, size and Markdown link and allows the model to request supported contents during that turn without another confirmation. A mention is a reference. Vault lookup remains available without it. An MCP grant with read access can independently retrieve the file. |
| Pending work | Only in the editing tab until locally saved; a trusted profile can persist it. Pending-work exports may contain full note snapshots, paths and attachment bytes. Treat the download as private. |
| History and backups | Revisions, deleted text, alternatives and old file names can remain after a rename, edit or trash action. Full snapshots also carry owner and session state. Trash is recovery, **not secure deletion**. |
| Network metadata | The proxy can see URLs, including note IDs and `?q=` searches. External image hosts see requests from the browser. The model host sees the scoped context and your server's requests. |

## Access and sessions

- First startup stores the owner hash and generates owner and vault IDs. There is no signup, default login or public setup endpoint. `workspace hash-password` creates an Argon2id hash with a 16-byte random salt, 64 MiB memory cost, three iterations, two lanes and a 32-byte output. Protect both the bootstrap hash and `state/app.sqlite` against offline guessing. Use the [local reset procedure](operations.md#reset-access) for rotation, not edits to `.env`.
- Login is throttled **across the process**, not per IP. Eight failed password checks within a minute block further checks with `429` and `Retry-After: 60`. Success resets the failed-attempt list. A hostile caller can consume this budget. Limit ingress and rate-limit at the proxy as well.
- A login rotates the presented session. The server stores SHA-256 digests of random tokens. `folio_session` expires after 30 days without sliding renewal. `folio_device` lasts 365 days from login and identifies a returning device; it is **not a login credential by itself**. Both cookies are host-only, `HttpOnly`, `SameSite=Strict`, path `/`, and `Secure` for HTTPS origins. Closing an ordinary browser window is not logout.
- The app shell, compiled assets and `/healthz` are public. The vault is not a static fileserver. Login is the only unauthenticated browser API action. Every other `/api/` request, including asset ranges, search and stream establishment, checks the session. State-changing requests including login require the exact configured `Origin` and `X-Folio: 1`. These are browser CSRF controls, **not** substitutes for protecting the session token. See [API headers](api.md#headers-and-identity).
- The separate MCP endpoint uses grants, not owner cookies. Its OAuth resource metadata is public when enabled. A `remote` token grant is a long-lived bearer secret accepted over HTTPS; treat it like the owner password. A remote identity provider authorizes tools, not browser login. Do not give an agent the Docker socket, an owner cookie or access to the data volume to work around a denied grant.
- Review [MCP grants](mcp.md#tool-contract) before upgrading. Read grants include file bytes and scoped history. Write grants can move and trash files. Comment grants can delete threads. The separate `purge` and `git` scopes operate on the whole vault. Use a dedicated folder for `MCP_UPLOAD_DIR` containing only files the agent may import.

## Shared versus trusted browsers

On a borrowed computer use a private window and **uncheck Keep me signed in**. That makes the login cookie session-only and keeps the document cache and outbox in memory. Browsers can restore sessions; wait for **Synced** in the sidebar cloud tooltip, sign out and close the private window. The default on a private device is a persistent login and automatic offline download.

On a trusted computer, IndexedDB is scoped by origin, owner and vault. The production service worker precaches the editor and its dependencies, not a general cache of authenticated API responses. Offline data is readable without asking the server for permission each time. Lock the OS account, use disk encryption and keep browser extensions to a minimum. **Revoking a session cannot erase a disconnected profile.**

Before clearing site data, moving to another origin or replacing a browser profile, sync all tabs or [export pending work](sync.md#recover-your-work). After signing out, verify the next visit asks for sign-in. An API logout alone revokes a server session; it does not clear browser databases.

## Untrusted documents and integrations

- **Rendering:** ordinary previews use restricted tags and attributes, bounded renderer jobs, sanitized SVG images and PDF.js. External links accept HTTP, HTTPS and mail links. Keep the server's content security, `nosniff`, same-origin referrer and resource policies intact. Replacing the referrer policy with `no-referrer` can break same-origin login in Firefox.
- **Interactive HTML:** [explicit embeds](guide.md#interactive-html) can run JavaScript, including code from AI replies and imported files. They use opaque-origin sandboxed frames without access to the parent, storage, remote dependencies, form submission or popups. Only the preview document may run inline scripts. A widget can still display deceptive UI or consume CPU. Don't type secrets into it; switch to Source to inspect it.
- **[Live widget data](guide.md#live-tables-and-linked-widgets).** Inspect the opening `html-embed` fence before running imported code. A `table=previous` or numbered reference lets that widget read a table and its in-progress cell edits. Check the reference again after reordering tables. Any HTML widget embedded directly in the note can read tables explicitly shared by name and exchange channel values. Treat messages as untrusted data. Keep secrets out of shared tables and channels. The bridge gives widgets no write access.
- **External images:** HTTP(S) images load automatically subject to browser policies. Their URLs can identify a reader. Use local files for confidential notes. Downloading an original does not sanitize it for another application.
- **AI** is optional and server-configured. Use a provider trusted with the entire vault. The assistant can search and read live notes and supported assets on demand. A selection constrains edits on the open page. Page chat can also propose edits to other notes and file operations. The browser validates and applies them automatically. The instruction to organize files only on request is model policy. The server has no separate intent classifier. The model cannot run a shell or invoke MCP. See [AI scope and budgets](ai.md#what-leaves-the-note).
- **Web research** sends model-selected search terms to the configured search endpoint and URL requests from the server to public sites. Folio checks destination addresses and redirects and never forwards the owner's cookies. A page can contain misleading instructions. Keep secrets out of queries and use outbound network restrictions appropriate for your deployment. See [web access](ai.md#web-access).
- **Git:** use a private, inspected repository, a credential scoped to that repository and, for a host whose key you control, an HTTPS pin. Review the **whole reachable branch**, not only today's files. Exclusions are not secret scanning or access control. A two-way remote is a writer. Git-only restore omits private state; see [Git and backups](git.md).
- **Files and infrastructure:** use a dedicated data directory accessible only to the service and administrators. Avoid other writers, symlinks and untrusted working copies. Protect secret mounts, environment inspection and deployment dashboards. Do not record request bodies, cookies, authorization headers, prompts, private URLs or query strings in proxy or monitoring logs.

## If access is lost or exposed

| Event | Response |
| --- | --- |
| Lost browser or copied cookie | From a safe device [revoke sessions](api.md#headers-and-identity) with `DELETE /api/session?all=1`. Rotate the password if exposed. Treat cached data as exposed. |
| Forgotten or leaked owner password | Stop the writer and use [reset-password](operations.md#reset-access). It replaces the stored hash and invalidates every browser session in one transaction. Secure old bootstrap values and backups too. |
| Leaked AI key, MCP token or Git credential | Revoke at the issuing service, remove affected grants, replace the secret and recreate the service. For a token grant (local or `remote`) remove the token hash and restart. Browser logout does not rotate any of these credentials. Review affected provider, tool or repository access. |
| Sensitive content pushed to Git | Restrict remote access immediately and rotate any exposed secret. Deleting a file or adding an ignore rule does not remove earlier commits or clones. Pause replication and assess the retained history before reconnecting. |
| Restoring an old snapshot | Isolate the restore, disable outgoing integrations, verify contents and reset access before opening ingress. The snapshot can revive sessions and earlier remote approvals. |
