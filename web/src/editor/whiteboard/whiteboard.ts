import { EditorView } from '@codemirror/view'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { loadPart } from '../../lib/lazyPart'
import { home } from '../../vault/address'
import { iconButton, unavailable } from '../parts/blockTools'
import type { Context } from '../render/markup'
import { coverOf, FullView, type FileProps } from '../parts/fullView'
import { coverNote, drawOpening, openPage } from '../parts/Opening'
import { pointerDrag } from '../parts/pointerDrag'
import type { EditorProps } from '../types'
import type { Board } from './WhiteboardPage'
import type { Scene } from './whiteboardScene'
import {
  bringInView,
  firstView,
  keepInView,
  pageView,
  wheelZoom,
  wholeView,
  zoomAt,
  type Box,
  type Drawn,
  type View,
} from './whiteboardView'
import './whiteboard.css'

// A canvas in the note: a window onto a drawing without edges, which can be moved around in
// it. It opens over the page for drawing, or on a page of its own (see WhiteboardPage.tsx).

/** What a canvas looked like when it was last on the page, by the ID of its file. */
const kept = new Map<string, { hash: string; scene: Scene; drawn: Drawn | null }>()
const views = new Map<string, View>()
/** Those from over the note, where more is around the same point than the window can show. */
const larger = new Set<string>()
/** What was in view on a page of its own. The windows stay where they are. */
const pageViews = new Map<string, View>()
/** Draws all windows onto a file again. */
const windows = new Map<string, Set<() => Promise<void>>>()
const redrawAll = (id: string) => Promise.allSettled(Array.from(windows.get(id) ?? [], (redraw) => redraw()))
/** The files that are open at full size. Their windows wait until that ends. */
const expanded = new Map<string, FullView>()
/** The same ones, once they can be drawn on. */
const boards = new Map<string, { scene: Scene; draw: (scene: Scene) => void }>()
/** A canvas that is open at full size. A change that is drawn there can be undone. */
export const openBoard = (id: string) => boards.get(id)

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string
    EXCALIDRAW_EXPORT_SOURCE?: string
  }
}

// Excalidraw is large, and only notes with a canvas need it.
export function loadScenes() {
  // Its fonts come from Folio and never from another site (see vite.config.ts).
  window.EXCALIDRAW_ASSET_PATH = home + 'excalidraw/'
  return loadPart(import('./whiteboardScene'))
}

function forget(page: FullView) {
  const { id } = page.file
  // It can be open again by now, on another page.
  if (expanded.get(id) !== page) return
  boards.delete(id)
  expanded.delete(id)
}

function keep(id: string, hash: string, scene: Scene) {
  kept.set(id, { hash, scene, drawn: kept.get(id)?.drawn ?? null })
}

function moveDots(element: HTMLElement, { x, y, zoom }: View) {
  const { clientWidth, clientHeight, style } = element
  style.setProperty('--zoom', String(zoom))
  style.setProperty('--x', clientWidth / 2 - x * zoom + 'px')
  style.setProperty('--y', clientHeight / 2 - y * zoom + 'px')
}

type FileAccess = Pick<EditorProps, 'openAsset'> & Partial<Pick<EditorProps, 'onError'>>

/** Opens a canvas over the page of the note. All windows onto it show the change when it closes. */
export async function openCanvas(
  note: EditorView,
  id: string,
  props: FileAccess,
  view: View = { x: 0, y: 0, zoom: 1 },
) {
  // Another file can be open by now, or another note.
  if (expanded.has(id) || coverOf(note) || !note.dom.isConnected) return
  const page = coverNote(note, id, 'Canvas', 'whiteboard-page')
  moveDots(page.element, view)
  try {
    await drawOn(page, props, () => ({
      view,
      autoFocus: true,
      move(next) {
        // Text in the note isn't larger than that of the page around it, unless someone
        // zoomed in there.
        views.set(id, { ...next, zoom: Math.min(next.zoom, Math.max(1, view.zoom)) })
        larger.add(id)
      },
    }))
  } catch (error) {
    if (await page.leave()) props.onError?.(errorMessage(error))
  }
}

/** Opens a canvas on a page of its own, until that says that it is `gone`. */
export function openCanvasPage(host: HTMLElement, id: string, props: () => FileProps) {
  const page = new FullView(id, 'Canvas', props)
  openPage(page, host, 'whiteboard-page')
  const start = (box: () => Box | null) => {
    const { element } = page
    const whole = () => {
      const { clientWidth: width, clientHeight: height } = element
      return pageView(box() ?? { x: 0, y: 0, width: 0, height: 0 }, { width, height })
    }
    const last = pageViews.get(id)
    return {
      view: last ?? whole(),
      refit: last ? undefined : whole,
      autoFocus: page.takesFocus,
      move: (next: View) => void pageViews.set(id, next),
    }
  }
  drawOn(page, props(), start).catch((error: unknown) => {
    if (page.isShown) drawOpening(page, errorMessage(error))
  })
  return page
}

async function drawOn(
  page: FullView,
  { openAsset, onError }: FileAccess,
  start: (box: () => Box | null) => Pick<Board, 'view' | 'refit' | 'autoFocus' | 'move'>,
) {
  const { id } = page.file
  expanded.set(id, page)
  page.close = async () => forget(page)
  const [{ readScene, writeScene, sceneBox }, { openWhiteboard }] = await Promise.all([
    loadScenes(),
    loadPart(import('./WhiteboardPage')),
  ])
  let scene: Scene
  let update: ((scene: Scene, undoable?: boolean) => void) | undefined
  const file = await openAsset(id, {
    read: () => writeScene(scene),
    show(text) {
      try {
        scene = readScene(text)
      } catch (error) {
        onError?.(error instanceof Error ? error.message : 'The canvas could not be read.')
        return
      }
      update?.(scene)
    },
  })
  let opened: Scene
  try {
    opened = scene = readScene(file.text)
  } catch (error) {
    await file.close().catch(() => {})
    throw error
  }
  if (!page.isShown) {
    // It was left before it was there. Someone can have opened it again since.
    keep(id, await file.close(), scene)
    return await redrawAll(id)
  }
  boards.set(id, {
    get scene() {
      return scene
    },
    draw(next) {
      scene = next
      file.changed()
      update?.(next, true)
    },
  })
  openWhiteboard(page, {
    ...start(() => sceneBox(scene)),
    scene,
    ready(show) {
      update = show
      if (scene !== opened) show(scene)
    },
    change(next) {
      scene = { ...scene, ...next }
      file.changed()
    },

    async close(gone) {
      try {
        keep(id, await file.close(gone), scene)
      } catch (error) {
        onError?.(errorMessage(error))
        // It stays open, unless nothing shows it any more.
        if (gone) {
          forget(page)
          void redrawAll(id)
        }
        throw error
      }
      forget(page)
      await redrawAll(id)
    },
  })
}

export async function whiteboard(
  host: HTMLElement,
  entry: Entry,
  {
    props,
    signal,
    showTools,
    editEmbed,
  }: Pick<Context, 'signal' | 'showTools' | 'editEmbed'> & {
    props: Pick<Context['props'], 'assetURL' | 'openAsset' | 'onError'>
  },
) {
  const { id } = entry
  const { assetURL, openAsset, onError } = props
  const pane = document.createElement('span')
  pane.className = 'fr-whiteboard'
  pane.role = 'group'
  pane.ariaLabel = 'Canvas'
  host.replaceChildren(pane)

  let drawn: Drawn | null = null
  const fitAll = iconButton('Fit canvas', 'fitAll', () => {
    if (!drawn) return
    const whole = wholeView(drawn, room())
    views.set(id, whole)
    place(whole, true)
  })
  const room = () => ({ width: pane.clientWidth, height: pane.clientHeight })
  const view = () => views.get(id) ?? (drawn ? firstView(drawn, room()) : { x: 0, y: 0, zoom: 1 })
  function place(next: View = view(), smooth = false) {
    const { width, height } = room()
    pane.classList.toggle('is-fitting', smooth)
    moveDots(pane, next)
    if (!drawn) return
    const [x, y] = [width / 2 + (drawn.x - next.x) * next.zoom, height / 2 + (drawn.y - next.y) * next.zoom]
    drawn.svg.style.transform = `translate(${x}px, ${y}px) scale(${next.zoom})`
  }
  function show(next: Drawn | null) {
    drawn = next
    pane.replaceChildren(...(drawn ? [drawn.svg] : []))
    pane.classList.toggle('is-empty', !drawn)
    fitAll.hidden = !drawn
    if (drawn && larger.delete(id)) views.set(id, bringInView(view(), drawn, room()))
    place()
  }

  // The last picture stays until the new version is here.
  const before = kept.get(id)?.drawn
  if (before) show({ ...before, svg: before.svg.cloneNode(true) as SVGSVGElement })
  const { readScene, drawScene } = await loadScenes()

  async function draw() {
    if (expanded.has(id)) return
    if (kept.get(id)?.hash !== entry.hash) {
      const response = await fetch(await assetURL(id), {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (!response.ok) throw unavailable('canvas')
      keep(id, entry.hash, readScene(await response.text()))
    }
    await redraw()
  }
  async function redraw() {
    const file = kept.get(id)
    // What was drawn could not be saved.
    if (!file) return draw()
    const next = await drawScene(file.scene)
    if (signal.aborted) return
    file.drawn = next
    show(next)
  }

  function moveTo(next: View) {
    const kept = keepInView(next, drawn!, room())
    views.set(id, kept)
    place(kept)
  }
  function zoom(from: View, factor: number, { clientX, clientY }: { clientX: number; clientY: number }) {
    const { left, top, width, height } = pane.getBoundingClientRect()
    moveTo(zoomAt(from, factor, { x: clientX - left - width / 2, y: clientY - top - height / 2 }))
  }

  // Without a key, the wheel belongs to the page. A pinch on a trackpad comes with Ctrl.
  pane.addEventListener(
    'wheel',
    (event) => {
      if (!drawn || !(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      zoom(view(), wheelZoom(event.deltaY), event)
    },
    { passive: false },
  )
  // Two fingers move and zoom, and one that moves up or down scrolls the page.
  let pinch: { view: View; distance: number; x: number; y: number } | undefined
  const fingers = ({ touches: [a, b] }: TouchEvent) => ({
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
  })
  pane.addEventListener(
    'touchstart',
    (event) => {
      pinch = drawn && event.touches.length === 2 ? { view: view(), ...fingers(event) } : undefined
      if (pinch) event.preventDefault()
    },
    { passive: false },
  )
  pane.addEventListener(
    'touchmove',
    (event) => {
      if (!pinch || event.touches.length !== 2) return
      event.preventDefault()
      const { distance, x, y } = fingers(event)
      const { view: from } = pinch
      const moved = { ...from, x: from.x - (x - pinch.x) / from.zoom, y: from.y - (y - pinch.y) / from.zoom }
      zoom(moved, distance / pinch.distance, { clientX: x, clientY: y })
    },
    { passive: false },
  )
  for (const type of ['touchend', 'touchcancel'] as const)
    pane.addEventListener(type, () => (pinch = undefined))

  let dragged = false
  pane.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || !drawn) return
    dragged = false
    const start = view()
    pointerDrag(pane, event, {
      move(dx, dy) {
        if (pinch || (!dragged && Math.hypot(dx, dy) < 3)) return
        dragged = true
        pane.classList.add('is-moving')
        moveTo({ ...start, x: start.x - dx / start.zoom, y: start.y - dy / start.zoom })
      },
      end: () => pane.classList.remove('is-moving'),
    })
  })
  pane.addEventListener('mousedown', (event) => event.preventDefault())
  pane.addEventListener('click', (event) => {
    // One without a drag selects the canvas, as with a picture.
    if (dragged || !drawn) event.stopPropagation()
    if (!drawn) void expand()
  })
  pane.addEventListener('dblclick', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (!dragged) void expand()
  })

  async function expand() {
    const editor = editEmbed && pane.closest<HTMLElement>('.cm-editor')
    const page = editor && EditorView.findFromDOM(editor)
    if (page && openAsset) await openCanvas(page, id, { openAsset, onError }, view())
  }
  const expandable = editEmbed && openAsset
  showTools?.(
    'canvas',
    fitAll,
    ...(expandable ? [iconButton('Expand canvas', 'maximize', () => void expand())] : []),
  )

  const others = windows.get(id) ?? new Set()
  windows.set(id, others.add(redraw))
  signal.addEventListener('abort', () => others.delete(redraw), { once: true })
  await draw()
  signal.throwIfAborted()
  const resized = new ResizeObserver(() => place())
  resized.observe(pane)
  signal.addEventListener('abort', () => resized.disconnect(), { once: true })
}
