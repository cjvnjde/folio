import { closeOnBackdrop } from '../backdrop'
import { iconButton } from './blockTools'
import { arrows, showPicture } from './reel'

// Show a picture over the page. From a gallery, the arrows, the arrow keys and
// the thumbnails go through all of its pictures.
export function zoom(image: HTMLImageElement) {
  const strip = image.closest('.fr-strip')
  const images = strip ? [...strip.querySelectorAll<HTMLImageElement>('.fr-picture > img')] : [image]
  let index = Math.max(0, images.indexOf(image))
  // Moving focus into the dialog can replace the editor widget. Keep the
  // lightbox independent of it and do not inherit a wiki thumbnail width.
  const copy = ({ src, alt }: HTMLImageElement) => {
    const full = new Image()
    full.referrerPolicy = 'no-referrer'
    full.alt = alt
    full.src = src
    return full
  }
  const pictures = images.map(copy)
  const dialog = document.createElement('dialog')
  dialog.className = 'fr-lightbox'
  dialog.tabIndex = -1
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'fr-zoomed'
  toggle.setAttribute('aria-label', 'Magnify image')
  const magnify = (large: boolean) => {
    toggle.classList.toggle('fr-magnified', large)
    toggle.setAttribute('aria-pressed', String(large))
  }
  toggle.onclick = () => magnify(!toggle.classList.contains('fr-magnified'))
  const close = () => dialog.close()
  const exit = iconButton('Close image preview', 'M6 6l12 12M6 18L18 6', close)
  exit.className = 'fr-close'
  dialog.append(toggle)
  let mark = () => {}
  const show = (next: number) => {
    if (!pictures[next]) return
    index = next
    magnify(false)
    toggle.replaceChildren(pictures[index])
    dialog.setAttribute('aria-label', pictures[index].alt || 'Image preview')
    mark()
  }
  if (pictures.length > 1) {
    dialog.classList.add('fr-lightbox-gallery')
    const count = document.createElement('span')
    count.className = 'fr-count'
    count.setAttribute('aria-live', 'polite')
    const previous = iconButton('Previous picture', arrows.previous, () => show(index - 1))
    const next = iconButton('Next picture', arrows.next, () => show(index + 1))
    previous.className = 'fr-arrow fr-previous'
    next.className = 'fr-arrow fr-next'
    const thumbs = document.createElement('div')
    thumbs.className = 'fr-thumbs'
    thumbs.setAttribute('role', 'group')
    thumbs.setAttribute('aria-label', 'Pictures in this gallery')
    const buttons = images.map((one, i) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.setAttribute('aria-label', one.alt || `Picture ${i + 1}`)
      button.onclick = () => show(i)
      const small = copy(one)
      small.alt = ''
      button.append(small)
      return button
    })
    thumbs.append(...buttons)
    mark = () => {
      const focused = document.activeElement
      count.textContent = `${index + 1} / ${pictures.length}`
      previous.hidden = !index
      next.hidden = index === pictures.length - 1
      buttons.forEach((button, i) => {
        if (i === index) button.setAttribute('aria-current', 'true')
        else button.removeAttribute('aria-current')
      })
      buttons[index].scrollIntoView({ block: 'nearest', inline: 'center' })
      // A hidden arrow would take the focus, and the arrow keys, with it.
      if ([previous, next].some((arrow) => arrow.hidden && arrow === focused)) dialog.focus()
    }
    dialog.append(previous, next, count, thumbs)
    dialog.onkeydown = (event) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
      if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      show(index + step)
    }
  }
  dialog.append(exit)
  closeOnBackdrop(dialog, close)
  dialog.onclose = () => {
    window.removeEventListener('popstate', close)
    dialog.remove()
    // Leave the gallery at the picture last looked at.
    if (strip?.isConnected) showPicture(images[index])
  }
  window.addEventListener('popstate', close)
  document.body.append(dialog)
  dialog.showModal()
  // The dialog itself takes the focus, so no control starts out highlighted.
  dialog.focus()
  show(index)
}
