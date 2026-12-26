import { blockTools, iconButton, relabel, showError } from '../parts/blockTools'
import type { Context } from '../render/markup'
import { pointerDrag } from '../parts/pointerDrag'
import { svgImage } from '../parts/svgImage'

/** Where the drawing itself is on the page, in an image that can be larger. */
export function drawingIn(image: HTMLImageElement) {
  const { left, top, width, height } = image.getBoundingClientRect()
  const [w, h] = image.style.aspectRatio.split('/').map(Number)
  const scale = Math.min(width / w, height / h)
  if (!scale) return null
  return new DOMRect(left + (width - w * scale) / 2, top + (height - h * scale) / 2, w * scale, h * scale)
}

/**
 * Shows a Mermaid diagram. One that can be edited opens over the page to be larger, and
 * another one grows in its place and can then be moved around. It takes the place of an
 * earlier one once it can be drawn.
 */
export async function diagram(
  host: HTMLElement,
  svg: string,
  { signal, showTools, isOpen, expand }: Pick<Context, 'signal' | 'showTools' | 'isOpen' | 'expand'>,
) {
  const viewport = document.createElement('span')
  viewport.className = 'fr-diagram'
  const image = new Image()
  image.alt = 'Mermaid diagram'
  // Reserve the final aspect ratio before the SVG blob decodes.
  const box = /viewBox=["']([^"']+)/.exec(svg)?.[1].trim().split(/[ ,]+/).map(Number)
  if (box && box[2] > 0 && box[3] > 0) {
    image.style.aspectRatio = box[2] + ' / ' + box[3]
    // Text in the diagram has the size of the page's text, unless that is too wide.
    image.style.setProperty('--width', box[2] + 'px')
    image.style.setProperty('--ratio', String(box[2] / box[3]))
  }
  image.draggable = false
  image.src = svgImage(svg, signal)
  image.onerror = () => showError(viewport, 'Diagram could not be displayed')
  viewport.append(image)
  // Wheel scrolling belongs to the page. Only an intentional drag pans a
  // magnified diagram, even when the pointer leaves the preview.
  let dragged = false,
    x = 0,
    y = 0
  viewport.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return
    dragged = false
    if (!viewport.classList.contains('fr-expanded')) return
    const startX = x,
      startY = y
    pointerDrag(viewport, event, {
      move(dx, dy) {
        if (!dragged && Math.hypot(dx, dy) < 3) return
        dragged = true
        x = startX + dx
        y = startY + dy
        image.style.transform = `translate3d(calc(-25% + ${x}px), ${y}px, 0)`
      },
    })
  }
  viewport.onclick = viewport.ondblclick = (event) => {
    if (dragged) event.stopPropagation()
  }
  function grow() {
    // A small diagram grows to the width of the page.
    const filled = viewport.classList.contains('fr-filled')
    if (
      filled ||
      (!host.closest('.fr-sized') && viewport.offsetWidth < host.closest('.fr-widget')!.clientWidth - 1)
    ) {
      viewport.classList.toggle('fr-filled')
      return label(!filled)
    }
    const height = viewport.offsetHeight
    const expanded = viewport.classList.toggle('fr-expanded')
    viewport.style.height = expanded ? height + 'px' : ''
    x = y = 0
    image.style.transform = expanded ? 'translateX(-25%)' : ''
    label(expanded)
  }
  function label(expanded: boolean) {
    if (expanded) relabel(toggle, 'Fit diagram', 'minimize')
    else relabel(toggle, 'Expand diagram', 'maximize')
    toggle.setAttribute('aria-pressed', String(expanded))
  }
  const toggle = iconButton('Expand diagram', 'maximize', async () => {
    if (!(await expand?.())) grow()
  })
  toggle.setAttribute('aria-pressed', 'false')
  if (host.firstElementChild) {
    // An image that can't be drawn says so itself.
    await image.decode?.().catch(() => {})
    signal.throwIfAborted()
  }
  if (isOpen?.()) return
  host.replaceChildren(viewport)
  if (showTools) showTools('diagram', toggle)
  else {
    host.classList.add('fr-diagram-preview')
    host.prepend(blockTools('diagram', { primary: [toggle] }))
  }
}
