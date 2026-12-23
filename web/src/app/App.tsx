import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
  type TouchEvent,
} from 'react'
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CodeXml,
  ClipboardCopy,
  Download,
  FilePlus2,
  FolderPlus,
  History,
  LayoutTemplate,
  Link2,
  ListTree,
  MessageSquare,
  PanelLeft,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
  WrapText,
  X,
} from 'lucide-react'
import { Drawer } from '@base-ui/react/drawer'
import { Menu } from '@base-ui/react/menu'
import type { BaseUIEvent } from '@base-ui/react/types'
import { findPage, findPages, pageAddress } from '../vault/address'
import { revokeSession } from '../api'
import { copyText } from '../ui/clipboard'
import { missingNotePath, relative, attachmentFolder, availableName, basename } from '../vault/paths'
import { useDeployedRelease } from './serviceWorker'
import { snippet } from '../markdown/plain'
import { isTemplate, newNote, relocate, templateFolder } from '../vault/templates'
import { rememberTheme, showTheme } from '../ui/theme'
import PageTitle from './PageTitle'
import { useExit } from '../ui/useExit'
import { useVault } from '../sync/useVault'
import Navigation from '../navigation/Navigation'
import Assistant from '../assistant/Assistant'
import Editor from '../editor/Editor'
import { RecentEditors } from '../editor/recent'
import { InsertTools } from '../editor/InsertTools'
import { Settings, type SettingsValues } from '../settings/Settings'
import { resolve, previewAsset } from '../editor/render'
import { rememberPicture } from '../editor/embeds'
import { imagePath, videoPath } from '../vault/fileTypes'
import { videoFileSize } from '../editor/video'
import { headings } from '../markdown/headings'
import { Versions } from '../history/Versions'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { MenuPopup } from '../ui/MenuPopup'
import { Modal } from '../ui/Modal'
import { PanelHeader } from '../ui/PanelHeader'
import { Sheet, useSheetTouches } from '../ui/Sheet'
import { keys } from '../ui/shortcuts'
import { notify, Toasts } from '../ui/Toasts'
import type { Entry, Hit } from '../api'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'
import type { EditorHandle } from '../editor/types'
import type { SourceRange } from '../markdown/passages'
import type { AssistantHandle } from '../assistant/types'
import type { NavigationHandle } from '../navigation/types'
import { saveNote } from '../vault/saveNote'
import { saveFile } from '../lib/saveFile'
import { pageTitle } from '../vault/titles'
import { errorMessage } from '../lib/errors'
import { decodeFragment } from '../vault/links'

const reviewTools = [
  ['Backlinks', Link2],
  ['History', History],
  ['Comments', MessageSquare],
] as const
type ReviewPanel = (typeof reviewTools)[number][0]
const panelTitle = (kind: ReviewPanel) => (kind === 'History' ? 'Version history' : kind)

interface Preferences extends SettingsValues {
  source: boolean
  left: boolean
  width: number
  chatWidth?: number
  outlineWidth?: number
  reviewWidth?: number
  chatMinimized: boolean
  side: ReviewPanel | 'Chat' | null
  outline: boolean
}
type Jump = string | number
interface Props {
  session: Session
  signIn: () => void
  signOut: () => void
}
const mobile = matchMedia('(max-width: 760px)'),
  phone = matchMedia('(max-width: 480px)'),
  compact = matchMedia('(max-width: 1120px)'),
  touch = matchMedia('(pointer: coarse)'),
  darkScheme = matchMedia('(prefers-color-scheme: dark)')
// A swipe to the right anywhere on the page brings in the file tree, since
// phones keep the very edge of the screen for going back. The page itself stays
// what it is: the drawer would hide it from screen readers and take over mice.
const swipeOpen = {
  role: undefined,
  'aria-hidden': undefined,
  style: { pointerEvents: undefined, touchAction: undefined },
  // Only a clearly sideways move counts, anything else may be a tap or scrolls.
  'data-base-ui-swipe-ignore': 'y',
  onPointerDown: (event: BaseUIEvent<PointerEvent<HTMLDivElement>>) => event.preventBaseUIHandler(),
  onTouchStart: (event: BaseUIEvent<TouchEvent<HTMLDivElement>>) => {
    const page = event.currentTarget
    const target = event.target as Element
    // Menus and dialogs of the page are inside it for React only.
    let swipes = page.contains(target) && !target.closest('.ai-layer, dialog, video, audio')
    // Scrolling a wide table back to its start shouldn't go on to the drawer.
    for (let el: Element | null = target; swipes && el !== page; el = el!.parentElement)
      swipes = !el!.scrollLeft
    // Over text the editor told its own menu to leave the touch alone, not this.
    Object.assign(event, { baseUIHandlerPrevented: !swipes })
  },
}
const defaults: Preferences = {
  fontSize: 0,
  contentWidth: 'narrow',
  ai: { enabled: true },
  revealMarkup: false,
  invisibles: false,
  source: false,
  left: true,
  width: 264,
  chatMinimized: false,
  side: null,
  outline: false,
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
function Asset({ entry, vault }: { entry: Entry; vault: Vault }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(
    () => previewAsset(host.current!, entry, vault.assetURL),
    [entry.id, entry.path, entry.hash, vault.assetURL],
  )
  const [error, setError] = useState('')
  async function original() {
    try {
      saveFile(basename(entry.path), await vault.assetURL(entry.id))
    } catch (e) {
      setError(errorMessage(e))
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
function Backlinks({
  id,
  vault,
  open,
}: {
  id: string
  vault: Vault
  open: (id: string, anchor: number) => void
}) {
  const { entries, links } = vault
  const [hits, setHits] = useState<Hit[] | string>()
  // Editing another note can change the incoming links without changing this note's revision.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void links(id, signal)
      .then((refs) => {
        if (!signal.aborted) setHits(refs.inbound)
      })
      .catch((error) => {
        if (!signal.aborted) setHits(error.message || 'Couldn’t load backlinks.')
      })
    return () => controller.abort()
  }, [id, entries, links])
  if (!hits) return <p>Loading backlinks…</p>
  if (typeof hits === 'string') return <p role="alert">{hits}</p>
  if (!hits.length)
    return (
      <div className="review-empty">
        <Link2 size={23} />
        <strong>No incoming links</strong>
      </div>
    )
  return hits.map((h) => (
    <button key={h.id + ':' + h.from} onClick={() => open(h.id, h.from)}>
      {h.path.replace(/\.md$/i, '')}
      <small>{snippet(h.excerpt)}</small>
    </button>
  ))
}

function NoteNavigation({
  vault,
  open,
  close,
}: {
  vault: Vault
  open: (id: string, anchor?: Jump) => void
  close: () => void
}) {
  const doc = vault.doc!
  return (
    <>
      <PanelHeader title="Backlinks" close={close} />
      <div className="context-body note-navigation">
        <Backlinks key={doc.id} id={doc.id} vault={vault} open={open} />
      </div>
    </>
  )
}

// The contents list marks the section being read: the caret's while the caret
// is on screen, otherwise the one in the middle of the page.
function Outline({
  doc,
  editor,
  open,
  close,
}: {
  doc: NonNullable<Vault['doc']>
  editor: RefObject<EditorHandle | null>
  open: (id: string, anchor?: Jump) => void
  close: () => void
}) {
  const sections = useMemo(() => headings(doc.text), [doc.text])
  const [offset, setOffset] = useState(-1)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let frame = 0,
      stop: (() => void) | undefined
    const read = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setOffset(editor.current?.readingOffset() ?? -1))
    }
    // A note that is still loading has no editor yet.
    const attach = () => {
      if (!editor.current) return void (frame = requestAnimationFrame(attach))
      stop = editor.current.watchReading(read)
      read()
    }
    attach()
    return () => {
      cancelAnimationFrame(frame)
      stop?.()
    }
  }, [editor, doc.id])
  const active = sections.findLast((h) => h.from <= offset)
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [active?.from])
  return (
    <>
      <PanelHeader title="Contents" close={close} />
      <div className="context-body note-navigation" ref={list}>
        {sections.length ? (
          sections.map((h) => (
            <button
              key={h.from}
              aria-current={h === active ? 'location' : undefined}
              style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
              onClick={() => open(doc.id, h.slug)}
            >
              {h.title}
            </button>
          ))
        ) : (
          <div className="review-empty">
            <ListTree size={23} />
            <strong>No headings yet</strong>
          </div>
        )}
      </div>
    </>
  )
}

// A handle on a panel's edge. Dragging or the arrow keys change the width,
// which a CSS variable on the workspace applies. A double-click or Enter
// restores the default. The note keeps at least 360px.
function PanelResize({
  label,
  edge,
  width,
  fallback,
  min,
  max,
  variable,
  save,
}: {
  label: string
  // The edge of the panel that holds the handle.
  edge: 'left' | 'right'
  width?: number
  fallback: number
  min: number
  max: number
  variable: string
  save: (width?: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<number>()
  const room = useRef(Infinity),
    anchor = useRef(0)
  const size = Math.max(min, Math.min(max, Math.round(drag ?? width ?? fallback)))
  const clamp = (n: number) => Math.max(min, Math.min(max, room.current, Math.round(n)))
  useLayoutEffect(() => {
    const host = ref.current!.closest<HTMLElement>('.workspace')!
    host.style.setProperty(variable, size + 'px')
    return () => void host.style.removeProperty(variable)
  }, [variable, size])
  function measure() {
    const panel = ref.current!.parentElement!.getBoundingClientRect()
    const page = document.querySelector('.page')?.getBoundingClientRect().width ?? Infinity
    room.current = Math.max(min, panel.width + page - 360)
    anchor.current = edge === 'left' ? panel.right : panel.left
  }
  // Which way ArrowRight moves the edge: wider for a handle on the right.
  const grow = edge === 'right' ? 1 : -1
  return (
    <div
      ref={ref}
      className={`resize resize-${edge}`}
      role="separator"
      aria-label={`Resize ${label}`}
      aria-orientation="vertical"
      title={`Resize ${label} · Double-click to reset`}
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      onKeyDown={(event) => {
        if (event.key === 'Enter') save()
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          measure()
          save(clamp(size + (event.key === 'ArrowRight' ? 12 : -12) * grow))
        }
      }}
      onDoubleClick={() => save()}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        measure()
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        setDrag(clamp(edge === 'left' ? anchor.current - event.clientX : event.clientX - anchor.current))
      }}
      onPointerUp={() => {
        if (drag !== undefined) save(drag)
      }}
      onLostPointerCapture={() => setDrag(undefined)}
    />
  )
}

export default function App({ session: initial, signIn, signOut }: Props) {
  const vault = useVault(initial)
  const [recent] = useState(() => new RecentEditors())
  const session = useMemo(() => ({ ...initial, ai: vault.ai }), [initial, vault.ai])
  const key = `folio.${session.vaultId}.`
  const [prefs, setPrefs] = useState<Preferences>(() => {
    try {
      const stored = JSON.parse(saved(key + 'preferences', '{}'))
      const { left, width, source, theme, ai, fontSize } = { ...defaults, ...stored }
      const contentWidth = stored.contentWidth ?? (stored.wide ? 'wide' : 'narrow')
      return {
        left,
        width,
        source,
        theme,
        fontSize: Number.isInteger(fontSize) && fontSize >= 12 && fontSize <= 24 ? fontSize : 0,
        contentWidth,
        side: null,
        outline: stored.outline === true,
        chatMinimized: stored.chatMinimized ?? !session.ai.configured,
        chatWidth: Number.isFinite(stored.chatWidth) ? stored.chatWidth : undefined,
        outlineWidth: Number.isFinite(stored.outlineWidth) ? stored.outlineWidth : undefined,
        reviewWidth: Number.isFinite(stored.reviewWidth) ? stored.reviewWidth : undefined,
        revealMarkup: stored.revealMarkup === true,
        invisibles: stored.invisibles === true,
        ai: { enabled: ai.enabled !== false },
      }
    } catch {
      return defaults
    }
  })
  const update = (change: Partial<Preferences>) => setPrefs((prev) => ({ ...prev, ...change }))
  useEffect(() => write(key + 'preferences', JSON.stringify(prefs)), [prefs, key])
  const [small, setSmall] = useState(mobile.matches),
    [onPhone, setOnPhone] = useState(phone.matches),
    [narrow, setNarrow] = useState(compact.matches),
    [systemDark, setSystemDark] = useState(darkScheme.matches),
    [drawer, setDrawer] = useState(false)
  const theme = prefs.theme ?? session.theme
  const dark = theme === 'dark' || (theme === 'system' && systemDark)
  useLayoutEffect(() => showTheme(dark), [dark])
  useEffect(() => rememberTheme(theme), [theme])
  useEffect(() => {
    const resize = () => {
      setSmall(mobile.matches)
      setOnPhone(phone.matches)
      setNarrow(compact.matches)
      setSystemDark(darkScheme.matches)
    }
    mobile.addEventListener('change', resize)
    phone.addEventListener('change', resize)
    compact.addEventListener('change', resize)
    darkScheme.addEventListener('change', resize)
    return () => {
      mobile.removeEventListener('change', resize)
      phone.removeEventListener('change', resize)
      compact.removeEventListener('change', resize)
      darkScheme.removeEventListener('change', resize)
    }
  }, [])
  const nav = useRef<NavigationHandle>(null),
    editor = useRef<EditorHandle>(null),
    title = useRef<HTMLInputElement>(null),
    assistant = useRef<AssistantHandle>(null)
  const [selection, setSelection] = useState<SourceRange | null>(null),
    [rect, setRect] = useState<DOMRect | null>(null),
    [historyHost, setHistoryHost] = useState<HTMLElement | null>(null)
  const [modal, setModal] = useState<'history' | 'link' | 'settings' | null>(null)
  const deployed = useDeployedRelease(modal === 'settings')
  const [target, setTarget] = useState<{
    matches: Entry[]
    path: string
    anchor?: string
    error?: string
  }>({ matches: [], path: '' })
  const [active, setActive] = useState(() => route() || saved(key + 'last', '')),
    [failed, setFailed] = useState('')
  const [fresh, setFresh] = useState('')
  const [reviewed, setReviewed] = useState(0)
  const review = vault.review && vault.review.cursor > reviewed ? vault.review : null
  const navigationId = useRef(0)
  const opening = useRef(false)
  const ready = useRef(false),
    nextJump = useRef<Jump | undefined>(decodeFragment(location.hash.slice(1)) || undefined),
    nextEnd = useRef<number | undefined>(undefined),
    focusNext = useRef(false),
    scroll = useRef(new Map<string, number>())
  const doc = vault.doc?.deleted ? null : vault.doc
  // Until its file is found, the open page is known by its address.
  const item = findPage(doc?.id ?? active, vault.entries)
  const entries = useRef(vault.entries)
  entries.current = vault.entries
  const side = doc && !drawer ? prefs.side : null
  const reviewPanel = useExit(small || side === 'Chat' ? null : side)
  const tools = reviewTools.filter(([kind]) => kind !== 'Comments' || prefs.ai.enabled)
  // A phone's top bar has no room for all of them.
  const inMenu = onPhone ? tools.filter(([kind]) => kind !== 'Comments') : []
  const chatPanel = useExit((!small && side === 'Chat') || null)
  const openTree = small ? drawer : prefs.left && !(narrow && side)
  const showTree = (value: boolean) => {
    if (small) {
      setDrawer(value)
      if (!value) return
      update({ side: null })
      // Android takes the focus back to a caret, which it draws over the drawer.
      getSelection()?.removeAllRanges()
    } else if (value && narrow) update({ left: true, side: null })
    else update({ left: value })
  }
  const panel = (value: Preferences['side']) => {
    setDrawer(false)
    // A small screen shows one panel at a time.
    update(small && value ? { side: value, outline: false } : { side: value })
    if (!value) refocus()
  }
  const outline = !!doc && doc.kind === 'note' && prefs.outline && !drawer
  const outlinePanel = useExit((!small && outline) || null)
  // A small screen has one sheet for all of them. It keeps what it shows until
  // it has slid away.
  const wanted: Preferences['side'] | 'Contents' = small ? (side ?? (outline ? 'Contents' : null)) : null
  const [shown, show] = useState(wanted)
  if (wanted && wanted !== shown) show(wanted)
  const sheet = small ? (wanted ?? shown) : null
  const workspace = useRef<HTMLDivElement>(null)
  const [sheetHost, setSheetHost] = useState<HTMLElement | null>(null)
  const touches = useSheetTouches()
  // On a touch screen the focus would bring up a keyboard nobody asked for.
  const refocus = () => {
    if (!touch.matches) editor.current?.focus()
  }
  // A panel that comes with the first note is just there. Later ones slide in.
  const [settled, settle] = useState(false)
  useEffect(() => settle(!!doc), [!!doc])
  const showOutline = (value: boolean) => {
    setDrawer(false)
    update(small && value ? { outline: true, side: null } : { outline: value })
    if (!value) refocus()
  }
  const onSelection = useCallback((r: SourceRange | null, b: DOMRect | null) => {
    setSelection(r)
    setRect(b)
  }, [])
  const jumpTo = useCallback((target: Jump, to?: number) => {
    if (typeof target === 'string' && /^comment-[A-Za-z0-9_-]+$/.test(target))
      assistant.current?.showThread(target.slice('comment-'.length))
    else editor.current?.jump(target, to)
  }, [])
  // The name in the address follows the file's. When another file gets the same
  // code, only the open page can tell whose address this is.
  const showAddress = useCallback((opened?: string) => {
    const found = findPages(route() ?? '', entries.current)
    const entry = found.length > 1 ? found.find((e) => e.id === opened) : found[0]
    if (!entry) return
    const address = pageAddress(entry, entries.current)
    if (location.pathname !== address) history.replaceState(history.state, '', address + location.hash)
  }, [])
  useEffect(() => showAddress(doc?.id), [vault.entries, doc?.id, showAddress])
  const open = useCallback(
    async (page: string, anchor?: Jump, push = true, to?: number) => {
      const intent = ++navigationId.current
      const found = findPages(page, entries.current)
      if (found.length > 1) {
        opening.current = false
        setFailed('This link fits more than one file.')
        setTarget({ path: page, anchor: typeof anchor === 'string' ? anchor : undefined, matches: found })
        setModal('link')
        return
      }
      const id = found[0]?.id ?? page
      const sameNote = id === doc?.id
      nextJump.current = sameNote ? undefined : anchor
      nextEnd.current = to
      opening.current = true
      try {
        await vault.open(id || null)
      } catch (error) {
        if (intent !== navigationId.current) return
        const message = errorMessage(error)
        if (doc) notify(message)
        else setFailed(message)
        return
      } finally {
        if (intent === navigationId.current) opening.current = false
      }
      if (intent !== navigationId.current) return
      const entry = findPage(id, entries.current)
      const url = id
        ? (entry ? pageAddress(entry, entries.current) : `/n/${id}`) +
          (typeof anchor === 'string' && anchor ? '#' + encodeURIComponent(anchor) : '')
        : '/'
      if (push && location.pathname + location.hash !== url) history.pushState({ anchor }, '', url)
      setDrawer(false)
      setFresh((created) => (created === id ? created : ''))
      if (mobile.matches) setPrefs((p) => ({ ...p, side: null }))
      setModal(null)
      setFailed('')
      write(key + 'last', id)
      setActive(id)
      if (sameNote) {
        if (anchor !== undefined) jumpTo(anchor, to)
        else refocus()
      }
    },
    [doc?.id, key, vault.open, notify, jumpTo],
  )
  useEffect(() => {
    if (vault.loading || opening.current) return
    if (ready.current) {
      // A deep link may be missing from the cached catalog, or become live
      // again after a restore. Retry on availability changes, never on every render.
      if (!doc && item?.kind === 'note' && !item.deleted)
        void open(item.id, decodeFragment(location.hash.slice(1)) || history.state?.anchor, false)
      return
    }
    ready.current = true
    const start = active || vault.entries.find((e) => e.kind === 'note' && !e.deleted)?.id
    if (start) {
      if (!route()) {
        history.replaceState(null, '', `/n/${start}`)
        showAddress()
      }
      void open(start, nextJump.current, false)
    }
  }, [
    vault.loading,
    vault.online,
    vault.expired,
    active,
    item?.id,
    item?.kind,
    item?.deleted,
    item?.revision,
    open,
  ])
  useEffect(() => {
    const pop = (e: PopStateEvent) => {
      showAddress()
      void open(route() || '', decodeFragment(location.hash.slice(1)) || e.state?.anchor, false)
    }
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [open])
  useLayoutEffect(() => {
    setSelection(null)
    setRect(null)
    if (!doc) return
    const jump = nextJump.current
    const end = nextEnd.current
    const focus = focusNext.current
    nextJump.current = undefined
    focusNext.current = false
    const frame = requestAnimationFrame(() => {
      if (jump !== undefined) return jumpTo(jump, end)
      editor.current?.restoreScroll(
        scroll.current.get(doc.id) ?? Number(saved(key + 'scroll.' + doc.id, '0')),
      )
      if (focus) editor.current?.focus()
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
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open],.signin')) return
      if (e.key === 'Escape') {
        if ((e.target as HTMLElement).closest('.ai-menu-anchor, .icon-picker, [role="menu"]')) return
        if (drawer) setDrawer(false)
        else if (side) panel(null)
        else {
          assistant.current?.collapse()
          editor.current?.focus()
        }
        return
      }
      if (historyHost?.firstChild) return
      if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).closest('.ai-composer')) return
      const k = e.key.toLowerCase(),
        cm = (e.target as HTMLElement).closest('.folio-editor .cm-content')
      if (!cm && (e.target as HTMLElement).closest('input,textarea,[contenteditable]')) return
      if (k === 'o' || k === 'k' || (k === 'f' && e.shiftKey)) nav.current?.search()
      else if (k === 'f' && doc) editor.current?.find()
      else if (k === 's') void vault.sync().catch((e) => notify(e.message))
      else if (k === 'e' && doc) update({ source: !prefs.source })
      else if (k === 'j' && doc && prefs.ai.enabled)
        assistant.current?.compose(editor.current?.getSelection() ?? null)
      else if (k === 'm' && e.altKey && selection && prefs.ai.enabled) assistant.current?.comment(selection)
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
    const [, hash] = target.split('#', 2)
    try {
      const anchor = hash && decodeFragment(hash),
        matches = resolve(target, wiki, source, vault.entries)
      if (matches.length === 1) {
        void open(matches[0].id, anchor)
        return
      }
      const path = missingNotePath(target, wiki, source)
      if (!path) return notify('Invalid link target')
      setTarget({ path, anchor, matches })
      setModal('link')
    } catch {
      notify('Invalid link target')
    }
  }
  function showTag(name: string) {
    setModal(null)
    nav.current?.search(name)
  }
  async function upload(file: File) {
    if (!doc) throw new Error('Open a note first.')
    const entry = await vault.upload(file, attachmentFolder(session.assets, doc.path))
    // Reserve the picture's shape before its first preview decodes it.
    if (file.type.startsWith('image/'))
      await createImageBitmap(file).then(
        (bitmap) => {
          rememberPicture(entry.hash || entry.id, bitmap.width, bitmap.height)
          bitmap.close()
        },
        () => undefined,
      )
    else if (videoPath.test(file.name))
      rememberPicture(entry.hash || entry.id, ...(await videoFileSize(file)))
    return entry
  }
  async function attach(files: File[]) {
    if (!doc) return ''
    const failed: string[] = []
    let links = '',
      gallery = false
    let error: unknown
    for (const file of files) {
      try {
        const entry = await upload(file)
        const label = file.name.replace(/\.[^.]+$/, '').replace(/[[\]\\]/g, '\\$&')
        const picture =
          file.type.startsWith('image/') || imagePath.test(file.name) || videoPath.test(file.name)
        const embed = picture || /^(audio|video)\//.test(file.type) || /\.html?$/i.test(file.name)
        // Pictures side by side on one line show as a gallery.
        if (links) links += picture && gallery ? ' ' : '\n'
        links += `${embed ? '!' : ''}[${label}](${relative(doc.path, entry.path)})`
        gallery = picture
      } catch (reason) {
        failed.push(file.name)
        error = reason
      }
    }
    // One bad file doesn't hold back the others.
    if (error && !links) throw error
    if (error) notify(`Could not attach ${failed.join(', ')}. ${errorMessage(error)}`)
    return links
  }
  async function saveTemplate() {
    if (!doc) return
    const name = doc.path.slice(doc.path.lastIndexOf('/') + 1)
    const path = availableName(vault.entries, templateFolder(vault.entries), name)
    try {
      const text = relocate(editor.current?.getText() ?? doc.text, doc.path, path)
      const entry = await vault.create(path, 'note', text)
      await open(entry.id)
      notify('Saved as a template. Write {{Where to?}} for a blank to fill in.')
    } catch (error) {
      notify(errorMessage(error))
    }
  }
  // Creates the note a link leads to.
  async function createLinked({ path, anchor }: typeof target) {
    const name = pageTitle(path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, ''))
    const entry = await vault.create(path, 'note', await newNote(path, name, vault.entries, vault.read))
    await open(entry.id, anchor)
  }
  function openCreated(entry: Entry) {
    setFresh(entry.id)
    void open(entry.id)
  }
  const paths = item?.path.split('/') || []
  const folders = paths.slice(0, -1)
  const parent = folders.join('/')
  const inFolder = vault.entries.some((e) => e.kind === 'folder' && !e.deleted && e.path === parent)
  async function logout() {
    try {
      await vault.flush()
      await vault.sync()
      await revokeSession()
      await vault.forget()
      signOut()
    } catch (error) {
      notify(errorMessage(error))
    }
  }
  const recover = () => {
    if (!item) return
    void vault
      .restore(item.id)
      .then(() => open(item.id))
      .catch((e) => notify(e.message))
  }
  const fileName = paths.at(-1)?.replace(/\.md$/i, '')
  const reveal = (p: string) => {
    showTree(true)
    nav.current?.reveal(p)
  }
  const navigation = (
    <Navigation
      ref={nav}
      session={session}
      vault={vault}
      active={active}
      onOpen={(id, anchor, to) => {
        // A touch keyboard would cover the note.
        focusNext.current = !touch.matches
        void open(id, anchor, true, to)
      }}
      onSignOut={logout}
      footer={
        <button className="fn-bin" onClick={() => setModal('settings')}>
          <SettingsIcon size={16} /> Settings
          {deployed && <small>Update ready</small>}
        </button>
      }
      onShowTree={() => showTree(true)}
      onCreated={openCreated}
      onDropNote={(entry, x, y) => editor.current?.dropNote(entry, x, y)}
      onClose={() => showTree(false)}
      onError={notify}
    />
  )
  const reviewContent = (kind: ReviewPanel) =>
    kind === 'Backlinks' ? (
      <NoteNavigation vault={vault} open={open} close={() => panel(null)} />
    ) : kind === 'History' && doc ? (
      <Versions
        key={doc.id}
        item={doc}
        vault={vault}
        close={() => panel(null)}
        dark={dark}
        onLink={link}
        onTag={showTag}
        previewHost={historyHost}
      />
    ) : null
  const contents = doc && (
    <Outline
      doc={doc}
      editor={editor}
      open={(id, anchor) => {
        if (small) update({ outline: false })
        void open(id, anchor)
      }}
      close={() => showOutline(false)}
    />
  )
  return (
    <div
      ref={workspace}
      className={'workspace' + (settled ? ' is-settled' : '')}
      {...touches.workspace}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return
        const link = (event.target as Element).closest('a')
        if (!link || link.target || link.hasAttribute('download') || link.origin !== location.origin) return
        const page = link.pathname.match(/^\/n\/([\w-]+)$/)?.[1]
        if (!page) return
        event.preventDefault()
        void open(page, link.hash.slice(1) || undefined)
      }}
    >
      <Drawer.Root
        open={small && drawer}
        swipeDirection="left"
        modal={false}
        // Escape has more to close than this. See above.
        onOpenChange={(open, { reason }) => reason !== 'escape-key' && showTree(open)}
      >
        {small ? (
          <Drawer.Portal keepMounted>
            <Drawer.Backdrop className="veil" />
            <Drawer.Viewport className="drawer">
              {/* Its focus would bring back the keyboard of a phone. */}
              <Drawer.Popup
                className="navigation"
                aria-label="Files"
                finalFocus={(type) => type === 'keyboard'}
              >
                <Drawer.Content className="drawer-content">{navigation}</Drawer.Content>
              </Drawer.Popup>
            </Drawer.Viewport>
          </Drawer.Portal>
        ) : (
          <aside className="navigation" inert={!openTree}>
            {navigation}
            <PanelResize
              label="sidebar"
              edge="right"
              width={prefs.width}
              fallback={defaults.width}
              min={200}
              max={420}
              variable="--sidebar"
              save={(width) => update({ width: width ?? defaults.width })}
            />
          </aside>
        )}
        {outlinePanel.shown && doc && (
          <aside
            className="context outline-panel"
            ref={outlinePanel.ref}
            aria-label="Contents"
            inert={outlinePanel.inert}
          >
            {contents}
            <PanelResize
              label="contents"
              edge="right"
              width={prefs.outlineWidth}
              fallback={248}
              min={200}
              max={420}
              variable="--outline-width"
              save={(outlineWidth) => update({ outlineWidth })}
            />
          </aside>
        )}
        <Drawer.SwipeArea
          render={<main className="page" />}
          disabled={!small || !!side || outline}
          {...swipeOpen}
        >
          <header className="topbar">
            {/* The tree of a small screen covers it, so nothing there has to move. */}
            {(small || !openTree) && (
              <button
                className="icon"
                title="Toggle sidebar"
                aria-expanded={openTree}
                onClick={() => showTree(!openTree)}
              >
                <PanelLeft />
              </button>
            )}
            <div className="crumbs">
              {(item?.deleted ? [] : folders).map((p, i) => (
                <span key={i}>
                  <button onClick={() => reveal(paths.slice(0, i + 1).join('/'))}>{p}</button>
                  <ChevronRight size={13} />
                </span>
              ))}
              {item && !item.deleted && (
                <>
                  <button
                    className="file-title"
                    title={doc ? 'Edit page title' : 'Reveal in tree'}
                    onClick={() => {
                      if (!doc) return reveal(item.path)
                      title.current?.focus()
                      title.current?.select()
                    }}
                  >
                    {fileName}
                  </button>
                  <Menu.Root>
                    <Menu.Trigger className="icon" aria-label="Page actions" title="Page actions">
                      <ChevronDown />
                    </Menu.Trigger>
                    <MenuPopup label="Page actions" align="start">
                      {doc ? (
                        <>
                          <Menu.Item onClick={() => showOutline(!outline)}>
                            <ListTree /> {outline ? 'Hide contents' : 'Show contents'}
                          </Menu.Item>
                          {inMenu.map(([kind, Icon]) => (
                            <Menu.Item key={kind} onClick={() => panel(kind)}>
                              <Icon /> {panelTitle(kind)}
                            </Menu.Item>
                          ))}
                          {/* Elsewhere it has a shortcut and is in the editor's menu. */}
                          {touch.matches && (
                            <Menu.Item onClick={() => editor.current?.find()}>
                              <Search /> Find in note
                            </Menu.Item>
                          )}
                          <Menu.Separator />
                          <Menu.Item
                            onClick={() => void copyText(editor.current?.getText() ?? doc.text, notify)}
                          >
                            <ClipboardCopy /> Copy as Markdown
                          </Menu.Item>
                          <Menu.Item
                            onClick={() => saveNote(doc.path, editor.current?.getText() ?? doc.text)}
                          >
                            <Download /> Download Markdown
                          </Menu.Item>
                          {!isTemplate(doc.path) && (
                            <Menu.Item onClick={saveTemplate}>
                              <LayoutTemplate /> Save as template
                            </Menu.Item>
                          )}
                        </>
                      ) : (
                        // An attachment has no history button in the page tools.
                        <Menu.Item onClick={() => setModal('history')}>
                          <History /> Version history
                        </Menu.Item>
                      )}
                    </MenuPopup>
                  </Menu.Root>
                </>
              )}
            </div>
            {doc && (
              <>
                <InsertTools editor={editor} />
                <div className="page-tools" role="group" aria-label="Page tools">
                  <button
                    className="icon"
                    aria-pressed={prefs.source}
                    aria-label={prefs.source ? 'Switch to Live Preview' : 'Switch to Source'}
                    title={`Switch to ${prefs.source ? 'Live Preview' : 'Source'} (${keys('Mod-e')})`}
                    onClick={() => update({ source: !prefs.source })}
                  >
                    {prefs.source ? <CodeXml /> : <WrapText />}
                  </button>
                  {tools
                    .filter((tool) => !inMenu.includes(tool))
                    .map(([kind, Icon]) => (
                      <button
                        key={kind}
                        className="icon"
                        aria-pressed={side === kind}
                        aria-label={panelTitle(kind)}
                        title={panelTitle(kind)}
                        onClick={() => panel(side === kind ? null : kind)}
                      >
                        <Icon />
                      </button>
                    ))}
                </div>
              </>
            )}
          </header>
          {(vault.expired || vault.error) && (
            <div className="alert" role="alert">
              {vault.error || 'Sign in to resume synchronization'}{' '}
              {vault.expired && <button onClick={signIn}>Sign in</button>}{' '}
              {vault.recovery && (
                <button
                  title={vault.recovery.path}
                  onClick={() =>
                    vault
                      .recovery!.save()
                      .then((entry) => open(entry.id))
                      .catch((e) => notify(e.message))
                  }
                >
                  Save as new note
                </button>
              )}
              <button onClick={() => vault.exportPending().catch((e) => notify(e.message))}>
                Export pending work
              </button>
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
          <div
            style={prefs.fontSize ? ({ '--ed-size': `${prefs.fontSize}px` } as CSSProperties) : undefined}
            className={`document-area ${prefs.contentWidth}${!prefs.ai.enabled || prefs.chatMinimized || side === 'Chat' ? ' no-ai' : ''}`}
          >
            {item && !item.deleted && item.kind === 'asset' ? (
              <Asset entry={item} vault={vault} />
            ) : doc?.kind === 'note' ? (
              <ErrorBoundary key={doc.id}>
                <Editor
                  recent={recent}
                  ref={editor}
                  doc={doc}
                  source={prefs.source}
                  revealMarkup={prefs.revealMarkup}
                  invisibles={prefs.invisibles}
                  comments={prefs.ai.enabled}
                  dark={dark}
                  vimMode={session.vimMode}
                  onSave={() => void vault.sync().catch((e) => notify(e.message))}
                  entries={vault.entries}
                  title={
                    <PageTitle
                      entry={doc}
                      inputRef={title}
                      fresh={fresh === doc.id}
                      focusEditor={(newLine) => {
                        // A new page from a template starts with its first blank.
                        if (fresh === doc.id && editor.current?.focusBlank()) return
                        if (newLine) editor.current?.openFirstLine()
                        else editor.current?.focus()
                      }}
                      onTitled={(title) => editor.current?.fillTitle(title)}
                      addProperties={() => editor.current?.addProperties()}
                      ai={
                        prefs.ai.enabled && session.ai.configured
                          ? { suggest: !!session.ai.model, imageModel: session.ai.imageModel || undefined }
                          : undefined
                      }
                      vault={vault}
                      uploadLimit={session.uploadLimit}
                      onError={notify}
                    />
                  }
                  pageTitle={() => title.current?.value ?? ''}
                  onChange={vault.edit}
                  onSelection={onSelection}
                  onLink={link}
                  onTag={showTag}
                  tags={vault.tags}
                  onMediaComment={(range, create) => assistant.current?.commentMedia(range, create)}
                  saveThread={vault.thread}
                  onThread={(id) => assistant.current?.showThread(id)}
                  read={vault.read}
                  assetURL={vault.assetURL}
                  onFiles={attach}
                  onUpload={upload}
                  imageModel={prefs.ai.enabled ? session.ai.imageModel : undefined}
                  onScroll={(top) => {
                    scroll.current.set(doc.id, top)
                  }}
                  onError={notify}
                />
              </ErrorBoundary>
            ) : vault.loading ? (
              <div className="loading">Opening vault…</div>
            ) : active && !item?.deleted && !failed && item?.kind === 'note' ? (
              <div className="loading">Opening file…</div>
            ) : (
              <div className="empty">
                <div>
                  <img width={40} height={40} src="/folio.svg" alt="" />
                  <h1>{item?.deleted ? 'In the trash' : active ? 'Note unavailable' : session.vaultName}</h1>
                  <p>
                    {active
                      ? failed || item?.path || 'This note is no longer in the vault.'
                      : 'Create a note or open a file to start writing.'}
                  </p>
                  {item?.deleted && (
                    <button onClick={recover}>
                      <RotateCcw />
                      Restore from trash
                    </button>
                  )}
                  {active && inFolder && (
                    <button onClick={() => reveal(parent)}>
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
                  <button onClick={() => nav.current?.search()}>
                    <Search />
                    Search vault <kbd>{keys('Mod-k')}</kbd>
                  </button>
                </div>
              </div>
            )}
            <Assistant
              ref={assistant}
              recent={recent}
              session={session}
              dark={dark}
              preferences={prefs.ai}
              vault={vault}
              editor={editor}
              selection={selection}
              rect={rect}
              chatHost={small ? (sheet === 'Chat' ? sheetHost : null) : chatPanel.element}
              minimized={prefs.chatMinimized}
              setMinimized={(chatMinimized) => update({ chatMinimized })}
              showChat={() => panel('Chat')}
              hideChat={() => panel(null)}
              commentsHost={
                small
                  ? sheet === 'Comments'
                    ? sheetHost
                    : null
                  : reviewPanel.shown === 'Comments'
                    ? reviewPanel.element
                    : null
              }
              showComments={() => panel('Comments')}
              hideComments={() => panel(null)}
              onTag={showTag}
              onError={notify}
            />
          </div>
          <div className="history-host" ref={setHistoryHost} />
        </Drawer.SwipeArea>
      </Drawer.Root>
      {small && doc && (
        <Sheet
          open={!!wanted}
          label={sheet === 'History' ? panelTitle(sheet) : (sheet ?? '')}
          className={
            sheet === 'Contents'
              ? 'outline-panel'
              : sheet === 'Chat'
                ? 'chat-panel'
                : `review-panel ${sheet?.toLowerCase()}-panel`
          }
          host={setSheetHost}
          container={workspace}
          touches={touches.sheet}
          close={() => {
            assistant.current?.collapse()
            update({ side: null, outline: false })
          }}
          onClosed={() => show(null)}
        >
          {sheet === 'Contents' ? contents : sheet && sheet !== 'Chat' && reviewContent(sheet)}
        </Sheet>
      )}
      {chatPanel.shown && doc && (
        <aside className="context chat-panel" ref={chatPanel.ref} aria-label="Chat" inert={chatPanel.inert}>
          <PanelResize
            label="chat"
            edge="left"
            width={prefs.chatWidth}
            fallback={Math.min(510, Math.max(346, window.innerWidth * 0.32))}
            min={320}
            max={900}
            variable="--chat-width"
            save={(chatWidth) => update({ chatWidth })}
          />
        </aside>
      )}
      {reviewPanel.shown && doc && (
        <aside
          className={`context review-panel ${reviewPanel.shown.toLowerCase()}-panel`}
          ref={reviewPanel.ref}
          aria-label={panelTitle(reviewPanel.shown)}
          inert={reviewPanel.inert}
        >
          {reviewContent(reviewPanel.shown)}
          <PanelResize
            label={panelTitle(reviewPanel.shown).toLowerCase()}
            edge="left"
            width={prefs.reviewWidth}
            fallback={306}
            min={260}
            max={560}
            variable="--review-width"
            save={(reviewWidth) => update({ reviewWidth })}
          />
        </aside>
      )}
      {modal === 'settings' && (
        <Settings
          deployed={deployed}
          pending={vault.pending}
          session={session}
          onModels={vault.setAI}
          values={prefs}
          update={(change) => {
            if (change.ai && !change.ai.enabled && (prefs.side === 'Chat' || prefs.side === 'Comments'))
              update({ ...change, side: null })
            else update(change)
          }}
          close={() => setModal(null)}
        />
      )}
      {modal === 'history' && item && (
        <Versions
          dark={dark}
          onLink={link}
          onTag={showTag}
          key={`compare-${item.id}`}
          item={item}
          vault={vault}
          close={() => setModal(null)}
        />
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
              onClick={() => createLinked(target).catch((e) => setTarget({ ...target, error: e.message }))}
            >
              Create {target.path}
            </button>
          )}
          {target.error && <p role="alert">{target.error}</p>}
        </Modal>
      )}
      <Toasts />
    </div>
  )
}
