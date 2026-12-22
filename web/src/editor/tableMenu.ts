import { icon, type IconName } from './icons'
import type { Axis, Change } from './tableModel'

// Use the page's coordinate space, not the horizontally scrolling table or the
// editor viewport. Both can otherwise clip a menu near the edge of a note.
export function tableMenu(
  anchor: HTMLElement,
  axis: Axis,
  index: number,
  count: number,
  choose: (action?: Change | 'fit') => void,
) {
  const menu = document.createElement('div')
  menu.className = 'menu fr-table-menu'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', anchor.getAttribute('aria-label')!)
  const items: HTMLButtonElement[] = []
  const column = axis === 'column'
  function option(action: Change | 'fit', label: string, name: IconName, disabled = false) {
    const item = document.createElement('button')
    item.type = 'button'
    item.setAttribute('role', 'menuitem')
    if (action === 'delete') item.className = 'danger'
    item.tabIndex = -1
    item.disabled = disabled
    item.append(icon(name), label)
    item.onclick = () => choose(action)
    menu.append(item)
    if (!disabled) items.push(item)
  }
  function separator() {
    const line = document.createElement('div')
    line.setAttribute('role', 'separator')
    menu.append(line)
  }
  option('before', column ? 'Insert column left' : 'Insert row above', column ? 'columnLeft' : 'rowAbove')
  option('after', column ? 'Insert column right' : 'Insert row below', column ? 'columnRight' : 'rowBelow')
  option('previous', column ? 'Move column left' : 'Move row up', column ? 'arrowLeft' : 'arrowUp', index === 0)
  option(
    'next',
    column ? 'Move column right' : 'Move row down',
    column ? 'arrowRight' : 'arrowDown',
    index === count - 1,
  )
  if (column) {
    separator()
    option('fit', 'Fit column to contents', 'fit')
  }
  separator()
  option('delete', `Delete ${axis}`, 'trash', count === 1)

  menu.onkeydown = (event) => {
    const current = items.indexOf(event.target as HTMLButtonElement)
    let next: number
    switch (event.key) {
      case 'ArrowUp':
        next = (current + items.length - 1) % items.length
        break
      case 'ArrowDown':
        next = (current + 1) % items.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = items.length - 1
        break
      case 'Escape':
      case 'Tab':
        event.preventDefault()
        choose()
        return
      default:
        return
    }
    event.preventDefault()
    items[next].focus()
  }

  // Measuring the menu below also makes this the first frame of its transition.
  menu.dataset.startingStyle = ''
  document.body.append(menu)
  anchor.setAttribute('aria-expanded', 'true')
  const point = anchor.getBoundingClientRect(),
    box = { width: menu.offsetWidth, height: menu.offsetHeight }
  const left = column ? point.right - box.width : point.right + 6
  const top = column ? point.bottom + 4 : point.top - 6
  const above = top + box.height + 6 > window.innerHeight && point.top > box.height + 10
  menu.style.left = Math.max(6, Math.min(left, window.innerWidth - box.width - 6)) + 'px'
  menu.style.top =
    Math.max(6, above ? point.top - box.height - 4 : Math.min(top, window.innerHeight - box.height - 6)) +
    'px'
  menu.style.setProperty('--transform-origin', `${above ? 'bottom' : 'top'} ${column ? 'right' : 'left'}`)
  delete menu.dataset.startingStyle
  items[0].focus({ preventScroll: true })

  const events = new AbortController()
  function dismiss(event: Event) {
    if (event.target instanceof Node && (menu.contains(event.target) || anchor.contains(event.target))) return
    if (
      event.target instanceof Element &&
      event.target.closest('.fr-table-grip') &&
      anchor.closest('table')?.contains(event.target)
    )
      return
    choose()
  }
  const options = { capture: true, signal: events.signal }
  document.addEventListener('pointerdown', dismiss, options)
  document.addEventListener('scroll', dismiss, options)
  window.addEventListener('resize', dismiss, options)
  return () => {
    events.abort()
    anchor.setAttribute('aria-expanded', 'false')
    menu.inert = true
    menu.dataset.endingStyle = ''
    void Promise.allSettled(menu.getAnimations().map((motion) => motion.finished)).then(() => menu.remove())
  }
}
