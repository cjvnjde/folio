import type { ChangeDesc } from '@codemirror/state'

interface Size {
  width: number
  height: number
}
interface SavedSize extends Size {
  from: number
  to: number
  kind: string
}

// Track occurrences, not URLs: the same picture can be a thumbnail in one
// paragraph and full size in another. No Markdown or undo history is changed.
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

const maximum = 16384
export class PreviewSizes {
  private readonly key: string
  private sizes: SavedSize[] = []
  private pending?: number

  constructor(id: string, length: number) {
    this.key = `folio.previewSizes.${id}`
    try {
      const stored = localStorage.getItem(this.key)
      if (!stored) return
      const sizes = JSON.parse(stored)
      if (Array.isArray(sizes))
        this.sizes = sizes.filter(
          (s) =>
            s &&
            typeof s.kind === 'string' &&
            Number.isInteger(s.from) && s.from >= 0 &&
            Number.isInteger(s.to) && s.from < s.to && s.to <= length &&
            Number.isInteger(s.width) && s.width > 0 && s.width <= maximum &&
            Number.isInteger(s.height) && s.height > 0 && s.height <= maximum,
        )
    } catch {
      /* Browser storage may be unavailable. */
    }
  }

  get(from: number, kind: string) {
    return this.sizes.find((s) => s.from === from && s.kind === kind)
  }

  set(from: number, to: number, kind: string, size?: Size) {
    this.sizes = this.sizes.filter((s) => s.from !== from)
    if (size) this.sizes.push({ from, to, kind, width: size.width, height: size.height })
    this.save()
  }

  map(changes: ChangeDesc) {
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
    try {
      if (this.sizes.length) localStorage.setItem(this.key, JSON.stringify(this.sizes))
      else localStorage.removeItem(this.key)
    } catch {
      /* Keep in-memory sizes when storage is blocked or full. */
    }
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
    frame.style.width = size ? `${size.width}px` : ''
    frame.style.height = size ? `${size.height}px` : ''
  }
  function commit(size?: Size) {
    apply(size)
    saved = size
    save(size)
  }
  if (initial) apply(initial)
  const handles = document.createElement('span')
  handles.className = 'fr-handles'
  for (const [edge, label] of Object.entries(edges)) {
    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = `fr-grip fr-${edge}`
    handle.tabIndex = edge === 'se' ? 0 : -1
    handle.title = `Resize from ${label} · Double-click to reset`
    handle.setAttribute('aria-label', `Resize preview from ${label}. Arrow keys resize; Enter resets.`)
    handle.value = edge
    handles.append(handle)
  }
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
    handle.setPointerCapture(event.pointerId)
    frame.classList.add('fr-resizing')
    handle.onpointermove = (move) => {
      if (move.pointerId !== event.pointerId) return
      const dx = move.clientX - event.clientX,
        dy = move.clientY - event.clientY
      if (!size && Math.abs(dx) + Math.abs(dy) < 3) return
      size = dragSize(start, handle.value, dx, dy, proportional && !move.shiftKey)
      apply(size)
    }
    handle.onpointerup = handle.onlostpointercapture = handle.onpointercancel = (end) => {
      if (end.pointerId !== event.pointerId) return
      handle.onpointermove = handle.onpointerup = handle.onlostpointercapture = handle.onpointercancel = null
      frame.classList.remove('fr-resizing')
      if (end.type !== 'pointerup') apply(saved)
      else if (size) commit(size)
    }
  }
  frame.append(handles)
}
