import { blockTools, iconButton, relabel, showError } from './blockTools'
import { svgImage } from './svgImage'

/** Shows a Mermaid diagram, which can grow and then be moved around. */
export function diagram(
  host: HTMLElement,
  svg: string,
  signal: AbortSignal,
  showTools?: (subject: string, primary: HTMLButtonElement) => void,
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
    image.style.setProperty('--natural', `min(${box[2]}px, ${box[2] / box[3]} * 60dvh)`)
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
    viewport.setPointerCapture(event.pointerId)
    viewport.onpointermove = (move) => {
      if (move.pointerId !== event.pointerId) return
      const dx = move.clientX - event.clientX,
        dy = move.clientY - event.clientY
      if (!dragged && Math.hypot(dx, dy) < 3) return
      dragged = true
      x = startX + dx
      y = startY + dy
      image.style.transform = `translate3d(calc(-25% + ${x}px), ${y}px, 0)`
    }
    viewport.onlostpointercapture = () => {
      viewport.onpointermove = null
    }
  }
  viewport.onclick = viewport.ondblclick = (event) => {
    if (dragged) event.stopPropagation()
  }
  function expand() {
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
  const toggle = iconButton('Expand diagram', 'maximize', expand)
  toggle.setAttribute('aria-pressed', 'false')
  host.replaceChildren(viewport)
  if (showTools) showTools('diagram', toggle)
  else {
    host.classList.add('fr-diagram-preview')
    host.prepend(blockTools('diagram', { primary: toggle }))
  }
}
