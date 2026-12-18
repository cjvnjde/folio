# Security and privacy

Folio is for **one owner**. Anyone with a valid owner session can read and change the entire vault, including trash, history and private page chat. There are no per-note sharing links or read-only browser accounts. A copied `/n/{id}` URL identifies a file, not a permission. For a restricted programmatic client use a dedicated [MCP grant](mcp.md).

Use a dedicated HTTPS origin, a long unique password, a private volume and encrypted backups. A server administrator, a process with volume access or someone controlling a trusted browser profile can read the data. Folio does not provide end-to-end encryption, an encrypted vault or a separate offline unlock password.

## What is stored and where it can go

| Data | Who can see it and when |
| --- | --- |
| Markdown, attachments and paths | The owner, server, trusted caches and permitted tools. Git checkpoints include eligible files and their historical versions. A private remote gets that history only after remote configuration and approval. |
| Comments, quotes and inline AI replies | In portable `.workspace/threads/` metadata. They can travel to Git and scoped tools. Commenting alone does not call the model. Asking in a thread can send its discussion. |
| Page chat | Successful prompts and replies in private SQLite history and potentially in a trusted browser. Not in the Git working tree. Clearing history does not remove backups, prior exports, model-provider records or edits already applied to a note. |
| Pending work | Only in the editing tab until locally saved; a trusted profile can persist it. Pending-work exports may contain full note snapshots, paths and attachment bytes. Treat the download as private. |
| History and backups | Revisions, deleted text, alternatives and old file names can remain after a rename, edit or trash action. Full snapshots also carry owner and session state. Trash is recovery, **not secure deletion**. |
| Network metadata | The proxy can see URLs, including note IDs and `?q=` searches. Approved external image hosts see image requests from the browser. The model host sees the scoped context and your server's requests. |

## Access and sessions

- First startup stores the owner hash and generates owner and vault IDs. There is no signup, default login or public setup endpoint. `workspace hash-password` creates an Argon2id hash with a 16-byte random salt, 64 MiB memory cost, three iterations, two lanes and a 32-byte output. Protect both the bootstrap hash and `state/app.sqlite` against offline guessing. Use the [local reset procedure](operations.md#reset-access) for rotation, not edits to `.env`.
- Login is throttled **across the process**, not per IP. Eight failed password checks within a minute block further checks with `429` and `Retry-After: 60`. Success resets the failed-attempt list. A hostile caller can consume this budget. Limit ingress and rate-limit at the proxy as well.
- A login rotates the presented session. The server stores SHA-256 digests of random tokens. `folio_session` expires after 30 days without sliding renewal. `folio_device` lasts 365 days from login and identifies a returning device; it is **not a login credential by itself**. Both cookies are host-only, `HttpOnly`, `SameSite=Strict`, path `/`, and `Secure` for HTTPS origins. Closing an ordinary browser window is not logout.
- The app shell, compiled assets and `/healthz` are public. The vault is not a static fileserver. Login is the only unauthenticated browser API action. Every other `/api/` request, including asset ranges, search and stream establishment, checks the session. State-changing requests including login require the exact configured `Origin` and `X-Folio: 1`. These are browser CSRF controls, **not** substitutes for protecting the session token. See [API headers](api.md#headers-and-identity).
- The separate MCP endpoint uses grants, not owner cookies. Its OAuth resource metadata is public when enabled. A remote identity provider authorizes tools, not browser login. Do not give an agent the Docker socket, an owner cookie or access to the data volume to work around a denied grant.

## Shared versus trusted browsers

On a borrowed computer use a private window and **leave trust unchecked**. The private document cache and outbox stay in memory in that mode. Session cookies, browser history, downloads, clipboard data and UI preferences may still persist. Wait for **Synced**, use **Sign out & forget**, then close the private session. Never trust a profile shared with other people.

On a trusted computer, IndexedDB is scoped by origin, owner and vault. The production service worker precaches the editor and its dependencies, not a general cache of authenticated API responses. Offline data is readable without asking the server for permission each time. Lock the OS account, use disk encryption and keep browser extensions to a minimum. **Revoking a session cannot erase a disconnected profile.**

Before clearing site data, moving to another origin or replacing a browser profile, sync all tabs or [export pending work](sync.md#recover-your-work). After **Sign out & forget**, verify the next visit asks for sign-in. An API logout alone revokes a server session; it does not clear browser databases.

## Untrusted documents and integrations

- **Rendering:** previews use restricted tags and attributes, bounded renderer jobs, sanitized SVG images and PDF.js. External links accept HTTP, HTTPS and mail links; arbitrary scripts, embedded forms and frames are not enabled. The content security policy restricts scripts, workers and connections to the application and blocks framing. Keep the server's `nosniff`, same-origin referrer and resource policies intact. Replacing the referrer policy with `no-referrer` can break same-origin login in Firefox.
- **External images:** the renderer blocks requests until you allow a specific HTTPS origin in Settings. The CSP itself permits HTTPS images. A grant covers every image on the origin; an image URL can identify a reader. Use local files for confidential notes. Downloading an original does not sanitize it for another application.
- **AI:** optional and server-configured. The model cannot run a shell or invoke MCP through the built-in assistant. Still treat instructions inside documents and model output as untrusted. Selection limits edits, not all disclosure: nearby text, prior messages, paths and explicitly attached context may be included. Enable **Preview AI edits before applying** to approve changes. Use [AI scope and budgets](ai.md#what-leaves-the-note) before sending sensitive text.
- **Git:** use a private, inspected repository, a scoped credential and the configured HTTPS pin. Review the **whole reachable branch**, not only today's files. Exclusions are not secret scanning or access control. A two-way remote is a writer. Git-only restore omits private state; see [Git and backups](git.md).
- **Files and infrastructure:** use a dedicated data directory accessible only to the service and administrators. Avoid other writers, symlinks and untrusted working copies. Protect secret mounts, environment inspection and deployment dashboards. Do not record request bodies, cookies, authorization headers, prompts, private URLs or query strings in proxy or monitoring logs.

## If access is lost or exposed

| Event | Response |
| --- | --- |
| Lost browser or copied cookie | From a safe device use **Revoke all sessions**. Rotate the password if it may be exposed. This blocks subsequent authenticated requests, not data already downloaded or necessarily an already-open stream. Treat cached data as exposed. |
| Forgotten or leaked owner password | Stop the writer and use [reset-password](operations.md#reset-access). It replaces the stored hash and invalidates every browser session in one transaction. Secure old bootstrap values and backups too. |
| Leaked AI key, MCP token or Git credential | Revoke at the issuing service, remove affected grants, replace the secret and recreate the service. For local MCP remove the token hash and restart. Browser logout does not rotate any of these credentials. Review affected provider, tool or repository access. |
| Sensitive content pushed to Git | Restrict remote access immediately and rotate any exposed secret. Deleting a file or adding an ignore rule does not remove earlier commits or clones. Pause replication and assess the retained history before reconnecting. |
| Restoring an old snapshot | Isolate the restore, disable outgoing integrations, verify contents and reset access before opening ingress. The snapshot can revive sessions and earlier remote approvals. |
