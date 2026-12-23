import { EditorView } from '@codemirror/view'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import { LoadError } from '../lib/lazyPart'
import { iconButton } from './blockTools'
import type { Context } from './markup'
import { pointerDrag } from './pointerDrag'
import type { Scene } from './whiteboardScene'
import { firstView, keepInView, type Drawn, type View } from './whiteboardView'
import './whiteboard.css'

// A drawing in the note: a window onto a canvas without edges, which can be moved around in
// it. It opens over the page for drawing (see WhiteboardPage.tsx).

/** What a drawing looked like when it was last on the page, by the ID of its file. */
const kept = new Map<string, { hash: string; scene: Scene; drawn: Drawn | null }>()
const views = new Map<string, View>()
/** Draws all windows onto a file again. */
const windows = new Map<string, Set<() => Promise<void>>>()
/** The files that are open over the page. Their windows wait until that ends. */
const expanded = new Set<string>()

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string
    EXCALIDRAW_EXPORT_SOURCE?: string
  }
}

// Excalidraw is large, and only notes with a drawing need it.
async function load() {
  // Its fonts come from Folio and never from another site (see vite.config.ts).
  window.EXCALIDRAW_ASSET_PATH = '/excalidraw/'
  try {
    return await import('./whiteboardScene')
  } catch (error) {
    throw new LoadError(error)
  }
}

export async function whiteboard(
  host: HTMLElement,
  entry: Entry,
  { props, signal, showTools, editEmbed }: Pick<Context, 'props' | 'signal' | 'showTools' | 'editEmbed'>,
) {
  const { id } = entry
  const { assetURL, openAsset, onError } = props
  const pane = document.createElement('span')
  pane.className = 'fr-whiteboard'
  pane.role = 'group'
  pane.ariaLabel = 'Drawing'
  host.replaceChildren(pane)

  let drawn: Drawn | null = null
  const room = () => ({ width: pane.clientWidth, height: pane.clientHeight })
  const view = () => views.get(id) ?? (drawn ? firstView(drawn, room()) : { x: 0, y: 0, zoom: 1 })
  function place(next: View = view()) {
    const { width, height } = room()
    pane.style.setProperty('--zoom', String(next.zoom))
    pane.style.setProperty('--x', width / 2 - next.x * next.zoom + 'px')
    pane.style.setProperty('--y', height / 2 - next.y * next.zoom + 'px')
    if (!drawn) return
    const [x, y] = [width / 2 + (drawn.x - next.x) * next.zoom, height / 2 + (drawn.y - next.y) * next.zoom]
    drawn.svg.style.transform = `translate(${x}px, ${y}px) scale(${next.zoom})`
  }
  function show(next: Drawn | null) {
    drawn = next
    pane.replaceChildren(...(drawn ? [drawn.svg] : []))
    pane.classList.toggle('is-empty', !drawn)
    place()
  }

  // The last picture stays until the new version is here.
  const before = kept.get(id)?.drawn
  if (before) show({ ...before, svg: before.svg.cloneNode(true) as SVGSVGElement })
  const { readScene, writeScene, drawScene } = await load()

  function keep(hash: string, scene: Scene) {
    kept.set(id, { hash, scene, drawn: kept.get(id)?.drawn ?? null })
  }
  async function draw() {
    if (expanded.has(id)) return
    if (kept.get(id)?.hash !== entry.hash) {
      const response = await fetch(await assetURL(id), {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (!response.ok) throw new Error('Drawing unavailable')
      keep(entry.hash, readScene(await response.text()))
    }
    await redraw()
  }
  async function redraw() {
    const file = kept.get(id)!
    const next = await drawScene(file.scene)
    if (signal.aborted) return
    file.drawn = next
    show(next)
  }

  // Wheel scrolling belongs to the page, so only dragging moves the drawing.
  let dragged = false
  pane.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || !drawn) return
    dragged = false
    const start = view()
    pointerDrag(pane, event, {
      move(dx, dy) {
        if (!dragged && Math.hypot(dx, dy) < 3) return
        dragged = true
        pane.classList.add('is-moving')
        const { zoom } = start
        const next = keepInView({ x: start.x - dx / zoom, y: start.y - dy / zoom, zoom }, drawn!, room())
        views.set(id, next)
        place(next)
      },
      end: () => pane.classList.remove('is-moving'),
    })
  })
  pane.addEventListener('mousedown', (event) => event.preventDefault())
  pane.addEventListener('click', (event) => {
    event.stopPropagation()
    if (!dragged && !drawn) void expand()
  })
  pane.addEventListener('dblclick', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (!dragged) void expand()
  })

  async function expand() {
    const editor = editEmbed && pane.closest<HTMLElement>('.cm-editor')
    const page = editor && EditorView.findFromDOM(editor)
    if (!page || !openAsset || expanded.has(id)) return
    expanded.add(id)
    try {
      const { openWhiteboard } = await import('./WhiteboardPage').catch((error: unknown) => {
        throw new LoadError(error)
      })
      let scene: Scene
      let update: ((scene: Scene) => void) | undefined
      const file = await openAsset(id, {
        read: () => writeScene(scene),
        show(text) {
          scene = readScene(text)
          update?.(scene)
        },
      })
      const opened = (scene = readScene(file.text))
      openWhiteboard(page, {
        scene,
        view: view(),
        ready(show) {
          update = show
          if (scene !== opened) show(scene)
        },
        change(next) {
          scene = { ...scene, ...next }
          file.changed()
        },
        // Text in the note isn't larger than that of the page around it.
        move: (next) => views.set(id, { ...next, zoom: Math.min(next.zoom, 1) }),
        async close() {
          try {
            keep(await file.close(), scene)
          } catch (error) {
            onError?.(errorMessage(error))
            throw error
          } finally {
            expanded.delete(id)
          }
          await Promise.allSettled(Array.from(windows.get(id) ?? [], (redraw) => redraw()))
        },
      })
    } catch (error) {
      expanded.delete(id)
      onError?.(errorMessage(error))
    }
  }
  if (editEmbed && openAsset)
    showTools?.(
      'drawing',
      iconButton('Expand drawing', 'maximize', () => void expand()),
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
