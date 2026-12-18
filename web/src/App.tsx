import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import {
  ArrowLeft,
  ChevronRight,
  CodeXml,
  Columns2,
  Download,
  Ellipsis,
  FilePlus2,
  FolderPlus,
  FolderOpen,
  History,
  Link2,
  ListTree,
  MessageSquare,
  PanelLeft,
  Search,
  Settings2,
  TextCursorInput,
  Trash2,
  WrapText,
  X,
} from 'lucide-react'
import { useVault } from './sync/useVault'
import Navigation from './navigation/Navigation'
import Assistant from './assistant/Assistant'
import Editor from './editor/Editor'
import { resolve, previewAsset } from './editor/render'
import { headings } from './headings'
import { Modal, Settings, Versions, type Preferences } from './Dialogs'
import type {
  AssistantHandle,
  EditorHandle,
  Entry,
  Hit,
  NavigationHandle,
  Range,
  Session,
  Vault,
} from './types'

type Side = 'Comments' | 'Outline' | 'Backlinks'
type Jump = string | number
interface Props {
  session: Session
  signIn: () => void
  signOut: () => void
  trust: () => void
}
const mobile = matchMedia('(max-width: 760px)'),
  darkScheme = matchMedia('(prefers-color-scheme: dark)')
const defaults: Preferences = {
  theme: 'system',
  wide: false,
  source: false,
  left: true,
  width: 264,
  preview: false,
  assets: '',
  origins: [],
  side: null,
}
function saved(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* preferences are optional */
  }
}
function route() {
  return location.pathname.match(/^\/n\/([\w-]+)/)?.[1]
}
function fragment() {
  try {
    return decodeURIComponent(location.hash.slice(1))
  } catch {
    return ''
  }
}
function relative(from: string, to: string) {
  const a = from.split('/').slice(0, -1),
    b = to.split('/')
  while (a.length && a[0] === b[0]) {
    a.shift()
    b.shift()
  }
  return '../'.repeat(a.length) + b.map(encodeURIComponent).join('/')
}
function download(doc: Entry, text: string) {
  const a = document.createElement('a')
  a.download = doc.path.split('/').pop()!
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

function Asset({ entry, vault }: { entry: Entry; vault: Vault }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => previewAsset(host.current!, entry, vault.assetURL), [entry, vault.assetURL])
  const [error, setError] = useState('')
  async function original() {
    try {
      const a = document.createElement('a')
      a.download = entry.path.split('/').pop()!
      a.href = await vault.assetURL(entry.id)
      a.click()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <div className="asset-view">
      <div ref={host} />
      <p>
        {entry.path} · {(entry.size / 1024).toFixed(1)} KB
      </p>
      <button onClick={original}>Download original</button>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
function Context({
  side,
  vault,
  host,
  open,
  close,
  select,
  notify,
}: {
  side: Side
  vault: Vault
  host: (v: HTMLDivElement | null) => void
  open: (id: string, anchor?: Jump) => void
  close: () => void
  select: (s: Side) => void
  notify: (s: string) => void
}) {
  const doc = vault.doc!,
    [hits, setHits] = useState<Hit[]>([])
  const sections = useMemo(() => (side === 'Outline' ? headings(doc.text) : []), [doc.text, side])
  useEffect(() => {
    let disposed = false
    if (side === 'Backlinks')
      void vault
        .links(doc.id)
        .then((refs) => {
          if (!disposed) setHits(refs.inbound)
        })
        .catch((e) => notify(e.message))
    return () => {
      disposed = true
    }
  }, [side, doc.id, doc.revision, vault.links, notify])
  return (
    <aside className="context" aria-label="Document details">
      <div className="tabs">
        {(['Comments', 'Outline', 'Backlinks'] as const).map((s) => (
          <button key={s} aria-pressed={s === side} onClick={() => select(s)}>
            {s}
          </button>
        ))}
        <button className="icon" title="Close panel" onClick={close}>
          <X />
        </button>
      </div>
      {side === 'Comments' ? (
        <div className="context-body" ref={host} />
      ) : (
        <div className="context-body outline">
          {side === 'Outline' ? (
            sections.length ? (
              sections.map((h) => (
                <button
                  key={h.from}
                  style={{ paddingLeft: 10 + Math.max(0, h.level - 1) * 12 }}
                  onClick={() => open(doc.id, h.slug)}
                >
                  {h.title}
                </button>
              ))
            ) : (
              <p>No headings yet.</p>
            )
          ) : hits.length ? (
            hits.map((h) => (
              <button key={`${h.id}:${h.from}`} onClick={() => open(h.id, h.from)}>
                {h.path}
                <small>{h.excerpt}</small>
              </button>
            ))
          ) : (
            <p>No incoming links.</p>
          )}
        </div>
      )}
    </aside>
  )
}

export default function App({ session, signIn, signOut, trust }: Props) {
  const vault = useVault(session),
    key = `folio.${session.vaultId}.`
  const [prefs, setPrefs] = useState<Preferences>(() => {
    try {
      return { ...defaults, ...JSON.parse(saved(key + 'preferences', '{}')) }
    } catch {
      return defaults
    }
  })
  const update = (change: Partial<Preferences>) => setPrefs((prev) => ({ ...prev, ...change }))
  useEffect(() => write(key + 'preferences', JSON.stringify(prefs)), [prefs, key])
  const [small, setSmall] = useState(mobile.matches),
    [systemDark, setSystemDark] = useState(darkScheme.matches),
    [drawer, setDrawer] = useState(false)
  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && systemDark)
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  useEffect(() => {
    const resize = () => {
      setSmall(mobile.matches)
      setSystemDark(darkScheme.matches)
    }
    mobile.addEventListener('change', resize)
    darkScheme.addEventListener('change', resize)
    return () => {
      mobile.removeEventListener('change', resize)
      darkScheme.removeEventListener('change', resize)
    }
  }, [])
  const nav = useRef<NavigationHandle>(null),
    editor = useRef<EditorHandle>(null),
    assistant = useRef<AssistantHandle>(null)
  const [selection, setSelection] = useState<Range | null>(null),
    [rect, setRect] = useState<DOMRect | null>(null),
    [host, setHost] = useState<HTMLDivElement | null>(null)
  const [toast, setToast] = useState(''),
    [modal, setModal] = useState<'settings' | 'history' | 'link' | 'rename' | null>(null),
    [menu, setMenu] = useState(false)
  const [target, setTarget] = useState<{
    matches: Entry[]
    path: string
    anchor?: string
  }>({ matches: [], path: '' })
  const [active, setActive] = useState(() => route() || saved(key + 'last', '')),
    [failed, setFailed] = useState('')
  const [rename, setRename] = useState('')
  const [reviewed, setReviewed] = useState(0)
  const review = vault.review && vault.review.cursor > reviewed ? vault.review : null
  const navigationId = useRef(0)
  const ready = useRef(false),
    nextJump = useRef<Jump | undefined>(fragment() || undefined),
    nextEnd = useRef<number | undefined>(undefined),
    scroll = useRef(new Map<string, number>())
  const item = vault.entries.find((e) => e.id === active),
    doc = vault.doc?.id === active && !item?.deleted ? vault.doc : null
  const openTree = small ? drawer : prefs.left
  const side = doc && !drawer ? prefs.side : null
  const notify = useCallback((s: string) => setToast(s), [])
  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(''), 5000)
    return () => clearTimeout(id)
  }, [toast])
  const showTree = (value: boolean) => {
    if (small) {
      setDrawer(value)
      if (value) update({ side: null })
    } else update({ left: value })
  }
  const panel = (value: Side | null) => {
    setDrawer(false)
    update({ side: value })
    if (!value) editor.current?.focus()
  }
  const onSelection = useCallback((r: Range | null, b: DOMRect | null) => {
    setSelection(r)
    setRect(b)
  }, [])
  const open = useCallback(
    async (id: string, anchor?: Jump, push = true, to?: number) => {
      const intent = ++navigationId.current
      if (editor.current && id !== active) {
        try {
          await vault.flush()
        } catch (error) {
          notify((error as Error).message)
          return
        }
        if (intent !== navigationId.current) return
      }
      const url = id
        ? `/n/${id}${typeof anchor === 'string' && anchor ? '#' + encodeURIComponent(anchor) : ''}`
        : '/'
      if (push && location.pathname + location.hash !== url) history.pushState({ anchor }, '', url)
      setDrawer(false)
      setMenu(false)
      if (mobile.matches) setPrefs((p) => ({ ...p, side: null }))
      setModal(null)
      setFailed('')
      write(key + 'last', id)
      if (id === active && editor.current) {
        if (anchor !== undefined) editor.current.jump(anchor, to)
        editor.current.focus()
        return
      }
      setSelection(null)
      setRect(null)
      setActive(id)
      nextJump.current = anchor
      nextEnd.current = to
      void vault.open(id || null).catch((e) => setFailed(e.message))
    },
    [active, key, vault.open, vault.flush, notify],
  )
  useEffect(() => {
    if (vault.loading || ready.current) return
    ready.current = true
    const start = active || vault.entries.find((e) => e.kind === 'note' && !e.deleted)?.id
    if (start) {
      if (!route()) history.replaceState(null, '', `/n/${start}`)
      open(start, nextJump.current, false)
    }
  }, [vault.loading, vault.entries, active, open])
  useEffect(() => {
    const pop = (e: PopStateEvent) => open(route() || '', fragment() || e.state?.anchor, false)
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [open])
  useLayoutEffect(() => {
    if (!doc) return
    const jump = nextJump.current
    const end = nextEnd.current
    nextJump.current = undefined
    const frame = requestAnimationFrame(() => {
      if (jump !== undefined) editor.current?.jump(jump, end)
      else
        editor.current?.restoreScroll(
          scroll.current.get(doc.id) ?? Number(saved(key + 'scroll.' + doc.id, '0')),
        )
    })
    return () => {
      cancelAnimationFrame(frame)
      write(key + 'scroll.' + doc.id, String(scroll.current.get(doc.id) ?? 0))
    }
  }, [doc?.id, key])
  useEffect(() => {
    document.title = item ? `${item.path} · ${session.vaultName}` : session.vaultName
  }, [item?.path, session.vaultName])
  useEffect(() => {
    if (!menu) return
    const outside = (e: MouseEvent) => {
      if (!(e.target as Element).closest('.file-menu')) setMenu(false)
    }
    document.addEventListener('click', outside)
    return () => document.removeEventListener('click', outside)
  }, [menu])
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open],.signin')) return
      if (e.key === 'Escape') {
        if (menu) setMenu(false)
        else if (drawer) setDrawer(false)
        else if (side) panel(null)
        else {
          assistant.current?.collapse()
          editor.current?.focus()
        }
        return
      }
      if (!(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase(),
        cm = (e.target as HTMLElement).closest('.cm-editor')
      if (!cm && (e.target as HTMLElement).closest('input,textarea,[contenteditable]')) return
      if (k === 'o') nav.current?.quick()
      else if (k === 'f' && e.shiftKey) nav.current?.search()
      else if (k === 's') void vault.sync().catch((e) => notify(e.message))
      else if (k === 'e' && doc) update({ source: !prefs.source })
      else if (k === 'j' && doc) assistant.current?.compose(editor.current?.getSelection() ?? null)
      else if (k === 'm' && e.altKey && selection) assistant.current?.comment(selection, 'comment')
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })
  function link(target: string, wiki: boolean, source = doc?.path ?? '') {
    if (/^(https?:|mailto:)/i.test(target)) {
      window.open(target, '_blank', 'noopener,noreferrer')
      return
    }
    const [raw, hash] = target.split('#', 2)
    try {
      const anchor = hash && decodeURIComponent(hash),
        matches = resolve(
          target,
          wiki,
          source,
          vault.entries.filter((e) => !e.deleted),
        )
      if (matches.length === 1) {
        open(matches[0].id, anchor)
        return
      }
      const name = decodeURIComponent(raw).trim()
      if (!name || /[:\\]/.test(name)) {
        notify('Cannot open this link')
        return
      }
      const parts =
        (wiki && name.includes('/')) || name.startsWith('/') ? [] : source.split('/').slice(0, -1)
      for (const part of name.split('/')) {
        if (!part || part === '.') continue
        if (part === '..') {
          if (!parts.pop()) throw new Error('Outside vault')
        } else parts.push(part)
      }
      const path = parts.join('/').replace(/(?:\.md)?$/i, '.md')
      setTarget({ path, anchor, matches })
      setModal('link')
    } catch {
      notify('Invalid link target')
    }
  }
  async function attach(files: File[]) {
    if (!doc) return ''
    const folder = prefs.assets || [...doc.path.split('/').slice(0, -1), 'assets'].join('/')
    const links = []
    for (const file of files) {
      const entry = await vault.upload(file, folder)
      const label = file.name.replace(/\.[^.]+$/, '').replace(/[[\]\\]/g, '\\$&')
      links.push(
        `${/^(image|audio|video)\//.test(file.type) ? '!' : ''}[${label}](${relative(doc.path, entry.path)})`,
      )
    }
    return links.join('\n')
  }
  const paths = item?.path.split('/') || []
  const settings = () => {
    setDrawer(false)
    setMenu(false)
    setModal('settings')
  }
  const recover = () => {
    if (!item) return
    void vault
      .restore(item.id)
      .then(() => open(item.id))
      .catch((e) => notify(e.message))
  }
  const run = (fn: () => void) => () => {
    setMenu(false)
    fn()
  }
  const fileName = paths.at(-1)?.replace(/\.md$/i, '')
  const reveal = (p: string) => {
    showTree(true)
    nav.current?.reveal(p)
  }
  const changeWidth = (width: number) => update({ width: Math.max(200, Math.min(width, 420)) })
  return (
    <div className="workspace" style={{ '--sidebar': prefs.width + 'px' } as CSSProperties}>
      {small && (drawer || side) && (
        <button
          className="veil"
          aria-label="Close sidebar"
          onClick={() => {
            setDrawer(false)
            panel(null)
          }}
        />
      )}
      <aside className="navigation" hidden={!openTree}>
        <Navigation
          ref={nav}
          session={session}
          vault={vault}
          active={active}
          onOpen={(id, anchor, to) => open(id, anchor, true, to)}
          onSettings={settings}
          onClose={() => showTree(false)}
          onError={notify}
        />
        {!small && (
          <div
            className="resize"
            role="separator"
            aria-label="Resize sidebar"
            aria-orientation="vertical"
            tabIndex={0}
            aria-valuemin={200}
            aria-valuemax={420}
            aria-valuenow={prefs.width}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
                changeWidth(prefs.width + (e.key === 'ArrowLeft' ? -12 : 12))
            }}
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) changeWidth(e.clientX)
            }}
          />
        )}
      </aside>
      <main className="page">
        <header className="topbar">
          <button className="icon" title="Toggle sidebar" onClick={() => showTree(!openTree)}>
            <PanelLeft />
          </button>
          <div className="crumbs">
            {paths.slice(0, -1).map((p, i) => (
              <span key={i}>
                <button onClick={() => reveal(paths.slice(0, i + 1).join('/'))}>{p}</button>
                <ChevronRight size={13} />
              </span>
            ))}
            {item && (
              <button
                className="file-title"
                title="Rename file"
                onClick={() => {
                  setRename(fileName!)
                  setModal('rename')
                }}
              >
                {fileName}
              </button>
            )}
          </div>
          <button
            className="save-state"
            title={vault.error || vault.status}
            onClick={() => (vault.expired ? signIn() : vault.sync().catch((e) => notify(e.message)))}
          >
            {vault.status}
          </button>
          {doc?.kind === 'note' && (
            <>
              <button
                className="mode"
                title="Toggle Live Preview / Source (Ctrl or ⌘ E)"
                onClick={() => update({ source: !prefs.source })}
              >
                {prefs.source ? <CodeXml /> : <WrapText />}
                <span>{prefs.source ? 'Source' : 'Live Preview'}</span>
              </button>
              <button
                className="icon"
                aria-pressed={side === 'Comments'}
                title="Comments"
                onClick={() => panel(side === 'Comments' ? null : 'Comments')}
              >
                <MessageSquare />
              </button>
            </>
          )}
          <div className="file-menu">
            <button
              className="icon"
              title="More actions"
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              <Ellipsis />
            </button>
            {menu && (
              <div className="popover menu">
                {doc?.kind === 'note' && (
                  <>
                    <button onClick={run(() => editor.current?.find())}>
                      <Search /> Find in note
                    </button>
                    <button onClick={run(() => panel('Outline'))}>
                      <ListTree /> Outline
                    </button>
                    <button onClick={run(() => panel('Backlinks'))}>
                      <Link2 /> Backlinks
                    </button>
                    <button onClick={run(() => assistant.current?.compose(selection))}>
                      <TextCursorInput /> Ask about page
                    </button>
                    <button onClick={run(() => update({ wide: !prefs.wide }))}>
                      <Columns2 />
                      {prefs.wide ? 'Readable width' : 'Full width'}
                    </button>
                    <button onClick={run(() => download(doc, editor.current?.getText() ?? doc.text))}>
                      <Download /> Download Markdown
                    </button>
                  </>
                )}
                {item && (
                  <>
                    <button onClick={run(() => reveal(item.path))}>
                      <FolderOpen /> Reveal in tree
                    </button>
                    <button onClick={run(() => setModal('history'))}>
                      <History /> Version history
                    </button>
                  </>
                )}
                <button onClick={settings}>
                  <Settings2 /> Settings
                </button>
              </div>
            )}
          </div>
        </header>
        {(vault.expired || vault.error) && (
          <div className="alert" role="alert">
            {vault.error || 'Sign in to resume synchronization'}{' '}
            {vault.expired && <button onClick={signIn}>Sign in</button>}{' '}
            <button onClick={() => vault.exportPending()}>Export pending work</button>
          </div>
        )}
        {review && (
          <div className="merge-notice row" role="status">
            <span title={review.summary}>
              {review.path} · {review.summary}
            </span>
            <button
              onClick={async () => {
                await open(review.id)
                setReviewed(review.cursor)
                setModal('history')
              }}
            >
              Review automatic merge
            </button>
            <button className="icon" title="Dismiss" onClick={() => setReviewed(review.cursor)}>
              <X />
            </button>
          </div>
        )}
        <div className={'document-area' + (prefs.wide ? ' wide' : '')}>
          {item && !item.deleted && item.kind === 'asset' ? (
            <Asset entry={item} vault={vault} />
          ) : doc?.kind === 'note' ? (
            <Editor
              key={active}
              ref={editor}
              doc={doc}
              source={prefs.source}
              dark={dark}
              entries={vault.entries}
              allowedOrigins={prefs.origins}
              onChange={vault.edit}
              onSelection={onSelection}
              onLink={link}
              onThread={(id) => assistant.current?.showThread(id)}
              read={vault.read}
              assetURL={vault.assetURL}
              onFiles={attach}
              onScroll={(top) => scroll.current.set(active, top)}
              onError={notify}
            />
          ) : vault.loading ? (
            <div className="loading">Opening vault…</div>
          ) : active && !item?.deleted && !failed && item ? (
            <div className="loading">Opening file…</div>
          ) : (
            <div className="empty">
              <div>
                <img width={40} height={40} src="/folio.svg" alt="" />
                <h1>{active ? 'Note unavailable' : session.vaultName}</h1>
                <p>
                  {active
                    ? failed || item?.path || 'This note is no longer in the vault.'
                    : 'Create a note or open a file to start writing.'}
                </p>
                {item?.deleted && (
                  <button onClick={recover}>
                    <Trash2 />
                    Restore from trash
                  </button>
                )}
                {active && (
                  <button onClick={() => reveal(paths.slice(0, -1).join('/'))}>
                    <ArrowLeft />
                    Show parent folder
                  </button>
                )}
                <button
                  onClick={() => {
                    showTree(true)
                    nav.current?.create('note')
                  }}
                >
                  <FilePlus2 />
                  New note
                </button>
                <button
                  onClick={() => {
                    showTree(true)
                    nav.current?.create('folder')
                  }}
                >
                  <FolderPlus />
                  New folder
                </button>
                <button onClick={() => nav.current?.quick()}>
                  <FolderOpen />
                  Open file <kbd>⌘ / Ctrl O</kbd>
                </button>
              </div>
            </div>
          )}
          <Assistant
            ref={assistant}
            session={session}
            vault={vault}
            editor={editor}
            selection={selection}
            rect={rect}
            preview={prefs.preview}
            commentsHost={host}
            showComments={() => panel('Comments')}
            hideComments={() => panel(null)}
            onOpen={open}
            onError={notify}
          />
        </div>
      </main>
      {side && doc && (
        <Context
          side={side}
          vault={vault}
          host={setHost}
          open={open}
          close={() => panel(null)}
          select={panel}
          notify={notify}
        />
      )}
      {modal === 'settings' && (
        <Settings
          prefs={prefs}
          update={update}
          session={session}
          vault={vault}
          trust={trust}
          signOut={signOut}
          close={() => setModal(null)}
        />
      )}
      {modal === 'history' && item && (
        <Versions item={item} vault={vault} close={() => setModal(null)} />
      )}
      {modal === 'rename' && item && (
        <Modal title="Rename file" close={() => setModal(null)}>
          <form
            className="rename"
            onSubmit={(e) => {
              e.preventDefault()
              const path = [
                ...paths.slice(0, -1),
                rename.trim() + (item.kind === 'note' && !/\.md$/i.test(rename) ? '.md' : ''),
              ].join('/')
              vault
                .move(item.id, path)
                .then(() => setModal(null))
                .catch((e) => notify(e.message))
            }}
          >
            <input
              aria-label="Filename"
              autoFocus
              required
              value={rename}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setRename(e.target.value)}
            />
            <button className="primary">Rename</button>
          </form>
        </Modal>
      )}
      {modal === 'link' && (
        <Modal
          title={target.matches.length ? 'Choose a destination' : 'Create linked note?'}
          close={() => setModal(null)}
        >
          {target.matches.length ? (
            target.matches.map((m) => (
              <button key={m.id} onClick={() => open(m.id, target.anchor)}>
                {m.path}
              </button>
            ))
          ) : (
            <button
              className="primary"
              onClick={() =>
                vault
                  .create(target.path, 'note')
                  .then((e) => open(e.id, target.anchor))
                  .catch((e) => notify(e.message))
              }
            >
              Create {target.path}
            </button>
          )}
        </Modal>
      )}
      {toast && (
        <button className="toast" role="alert" onClick={() => setToast('')}>
          {toast}
          <X size={14} />
        </button>
      )}
    </div>
  )
}
