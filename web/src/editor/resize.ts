import type { ChangeDesc } from '@codemirror/state'
import { readStoredJSON, store } from '../lib/storage'
import { Places } from './places'
import { pointerDrag } from './pointerDrag'

export interface Size {
  fullWidth?: boolean
  width: number
  height: number
}
export interface SavedSize extends Size {
  columns?: number[]
  from: number
  to: number
  kind: string
}

const between = (value: unknown, least: number, most: number) =>
  Number.isInteger(value) && Number(value) >= least && Number(value) <= most

// What this browser kept can be older than this version of the app, or damaged.
function isSavedSize(value: unknown): value is SavedSize {
  if (typeof value !== 'object' || !value) return false
  const { kind, from, to, width, height, fullWidth, columns } = value as Record<string, unknown>
  return (
    typeof kind === 'string' &&
    between(from, 0, Infinity) &&
    between(to, Number(from) + 1, Infinity) &&
    between(width, 0, 16384) &&
    between(height, 0, 16384) &&
    (fullWidth === undefined || typeof fullWidth === 'boolean') &&
    (columns === undefined || (Array.isArray(columns) && columns.every((n) => between(n, 1, 4096))))
  )
}

// Track occurrences, not URLs: the same picture can be a thumbnail in one
// paragraph and full size in another. Presentation stays out of the Markdown.
export function mapSizes(sizes: SavedSize[], changes: ChangeDesc) {
  let next: SavedSize[] | undefined
  for (let i = 0; i < sizes.length; ++i) {
    const size = sizes[i]
    const from = changes.mapPos(size.from, 1),
      to = changes.mapPos(size.to, -1)
    if (from === size.from && to === size.to) next?.push(size)
    else {
      next ??= sizes.slice(0, i)
      if (from < to) next.push({ ...size, from, to })
    }
  }
  return next ?? sizes
}

export const maximum = 8192
export class PreviewSizes {
  private readonly key: string
  private sizes: SavedSize[] = []
  private pending?: number
  private measured = new Map<string, number>()
  private listeners = new Set<() => void>()
  // How far each gallery is scrolled.
  readonly scrolled = new Places<number>()

  measure(key: string, height?: number) {
    if (height && height > 0) {
      this.measured.set(key, height)
      if (this.measured.size > 128) this.measured.delete(this.measured.keys().next().value!)
    }
    return this.measured.get(key)
  }
  listen(listener: () => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  refresh() {
    for (const listener of this.listeners) listener()
  }

  constructor(id: string, length: number) {
    this.key = `folio.previewSizes.${id}`
    const stored = readStoredJSON(this.key)
    if (!Array.isArray(stored)) return
    this.sizes = stored
      .filter((size) => isSavedSize(size) && size.to <= length)
      .map((size) => ({
        ...size,
        width: Math.min(maximum, size.width),
        height: Math.min(maximum, size.height),
      }))
  }

  get(from: number, kind: string) {
    return this.sizes.find((s) => s.from === from && s.kind === kind)
  }

  set(from: number, to: number, kind: string, size?: Size & { columns?: number[] }) {
    this.sizes = this.sizes.filter((s) => s.from !== from)
    if (size)
      this.sizes.push({
        from,
        to,
        kind,
        width: size.width,
        fullWidth: size.fullWidth,
        height: size.height,
        columns: size.columns?.slice(),
      })
    this.save()
  }

  map(changes: ChangeDesc) {
    this.scrolled.map(changes)
    const sizes = mapSizes(this.sizes, changes)
    if (sizes === this.sizes) return
    this.sizes = sizes
    if (!this.pending) this.pending = window.setTimeout(this.save, 500)
  }

  flush = () => {
    if (this.pending) this.save()
  }

  private save = () => {
    clearTimeout(this.pending)
    this.pending = undefined
    store(this.key, this.sizes.length ? JSON.stringify(this.sizes) : null)
  }
}

export function dragSize(start: Size, edge: string, dx: number, dy: number, proportional: boolean) {
  const x = edge.includes('w') ? -dx : edge.includes('e') ? dx : 0
  const y = edge.includes('n') ? -dy : edge.includes('s') ? dy : 0
  if (proportional && edge.length === 2) {
    const delta = Math.abs(x / start.width) > Math.abs(y / start.height) ? x / start.width : y / start.height
    const factor = Math.min(
      maximum / start.width,
      maximum / start.height,
      Math.max(48 / start.width, 32 / start.height, 1 + delta),
    )
    return { width: Math.round(start.width * factor), height: Math.round(start.height * factor) }
  }
  return {
    width: Math.min(maximum, Math.max(x ? 48 : 1, Math.round(start.width + x))),
    height: Math.min(maximum, Math.max(y ? 32 : 1, Math.round(start.height + y))),
  }
}

// How close the mouse gets to an edge before the grip there shows.
const REACH = 32

/** The edge or corner that a point in a box is close to. Empty in the middle. */
export function edgeNear({ left, top, width, height }: Omit<DOMRect, 'toJSON'>, x: number, y: number) {
  const side = (at: number, length: number, start: string, end: string) => {
    const reach = Math.min(REACH, length / 2)
    return at < reach ? start : at > length - reach ? end : ''
  }
  return side(y - top, height, 'n', 's') + side(x - left, width, 'w', 'e')
}

const edges = {
  nw: 'top left',
  n: 'top',
  ne: 'top right',
  e: 'right',
  se: 'bottom right',
  s: 'bottom',
  sw: 'bottom left',
  w: 'left',
}

export function resizable(frame: HTMLElement, initial: Size | undefined, save: (size?: Size) => void) {
  let saved = initial
  function apply(size?: Size) {
    frame.classList.toggle('fr-sized', !!size)
    const width = size?.fullWidth ? 'var(--ed-full)' : size?.width ? `${size.width}px` : ''
    frame.style.width = width
    frame.style.setProperty('--frame-width', width)
    frame.classList.toggle('fr-auto-height', !!width && !size?.height)
    frame.style.height = size?.height ? `${size.height}px` : ''
  }
  function commit(size?: Size) {
    apply(size)
    saved = size
    save(size)
  }
  if (initial) apply(initial)
  const handles = document.createElement('span')
  handles.className = 'fr-handles'
  const grips = new Map<string, HTMLElement>()
  for (const [edge, label] of Object.entries(edges)) {
    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = `fr-grip fr-${edge}`
    handle.tabIndex = edge === 'se' ? 0 : -1
    handle.title = `Resize from ${label} · Double-click to reset`
    handle.setAttribute('aria-label', `Resize preview from ${label}. Arrow keys resize; Enter resets.`)
    handle.value = edge
    grips.set(edge, handle)
    handles.append(handle)
  }
  // A selected block has its whole frame. Others get the one grip that the mouse is close to.
  let near: HTMLElement | undefined
  function approach(edge = '') {
    const next = grips.get(edge)
    if (next === near) return
    near?.classList.remove('is-near')
    near = next
    near?.classList.add('is-near')
  }
  const follow = ({ target, pointerType, buttons, clientX, clientY }: PointerEvent) => {
    if (pointerType === 'touch' || buttons) return
    // A page in the block keeps the mouse to itself, so it is not known where that goes.
    if (target instanceof HTMLIFrameElement) approach()
    else approach(edgeNear(frame.getBoundingClientRect(), clientX, clientY))
  }
  frame.addEventListener('pointerover', follow)
  frame.addEventListener('pointermove', follow)
  frame.addEventListener('pointerleave', () => approach())
  handles.onkeydown = (event) => {
    if (!event.key.startsWith('Arrow')) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 32 : 8
    const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0
    const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0
    commit(dragSize(frame.getBoundingClientRect(), 'se', dx, dy, false))
  }
  handles.onclick = (event) => {
    if (event.detail === 0 || event.detail === 2) commit()
  }
  handles.onpointerdown = (event) => {
    const handle = event.target
    if (!(handle instanceof HTMLButtonElement) || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    const start = frame.getBoundingClientRect()
    const proportional = !!frame.querySelector('.fr-media > video, .fr-picture:not(.fr-note *)')
    let size: Size | undefined
    frame.classList.add('fr-resizing')
    pointerDrag(handle, event, {
      move(dx, dy, { shiftKey }) {
        if (!size && Math.abs(dx) + Math.abs(dy) < 3) return
        size = dragSize(start, handle.value, dx, dy, proportional && !shiftKey)
        apply(size)
      },
      end(complete) {
        frame.classList.remove('fr-resizing')
        if (!complete) apply(saved)
        else if (size) commit(size)
      },
    })
  }
  frame.append(handles)
  return (size?: Size) => {
    saved = size
    apply(size)
  }
}
