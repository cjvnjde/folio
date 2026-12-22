import { closeOnBackdrop } from '../backdrop'
import { iconButton } from './blockTools'
import { arrows, showPicture } from './reel'
import { firstFrame, isVideo, player, playSign, SitePlayer, stillLabel, unload, type Still } from './video'

// Show a picture over the page, or play it if it is a video. From a gallery,
// the arrows, the arrow keys and the thumbnails go through all of its pictures.
export function zoom(still: Still) {
  const strip = still.closest('.fr-strip')
  const stills = strip ? [...strip.querySelectorAll<Still>('.fr-picture > :is(img, video)')] : [still]
  let index = Math.max(0, stills.indexOf(still))
  // Moving focus into the dialog can replace the editor widget. Keep the
  // lightbox independent of it and do not inherit a wiki thumbnail width.
  const copy = ({ src, alt }: HTMLImageElement) => {
    const full = new Image()
    full.referrerPolicy = 'no-referrer'
    full.alt = alt
    full.src = src
    return full
  }
  const pictures = stills.map((one) =>
    one instanceof HTMLVideoElement ? player(one) : isVideo(one) ? new SitePlayer(one) : copy(one),
  )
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
  const exit = iconButton('Close preview', 'M6 6l12 12M6 18L18 6', close)
  exit.className = 'fr-close'
  // An image is in a button that magnifies it. A video has controls of its own.
  let stage: HTMLElement = toggle
  dialog.append(stage)
  let mark = () => {}
  // A video that leaves the page pauses, and waits there for its next turn.
  const show = (next: number, play = false) => {
    const picture = pictures[next]
    if (!picture) return
    const last = pictures[index]
    if (last instanceof SitePlayer && last !== picture) last.stop()
    index = next
    magnify(false)
    let shown: HTMLElement = toggle
    if (picture instanceof HTMLImageElement) toggle.replaceChildren(picture)
    else if (picture instanceof SitePlayer) shown = picture.element
    else {
      picture.preload = 'metadata'
      shown = picture
    }
    if (shown !== stage) stage.replaceWith(shown)
    stage = shown
    dialog.setAttribute('aria-label', stillLabel(stills[index]) || (shown === toggle ? 'Image preview' : 'Video'))
    mark()
    if (!play) return
    if (picture instanceof SitePlayer) picture.play()
    // Without permission to play, the controls are still there.
    else if (picture instanceof HTMLVideoElement) picture.play().catch(() => {})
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
    const buttons = stills.map((one, i) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.setAttribute('aria-label', stillLabel(one) || `Picture ${i + 1}`)
      button.onclick = () => show(i)
      if (one instanceof HTMLVideoElement) button.append(firstFrame(one.src, ''), playSign())
      else {
        const small = copy(one)
        small.alt = ''
        button.append(small)
        if (isVideo(one)) button.append(playSign())
      }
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
  }
  dialog.onkeydown = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    // A video with the focus uses these keys itself.
    if (event.target instanceof HTMLVideoElement) return
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (step && pictures.length > 1) {
      event.preventDefault()
      show(index + step)
    } else if (event.key === ' ' && event.target === dialog && stage !== toggle) {
      event.preventDefault()
      const picture = pictures[index]
      // Another site's player listens for its own keys once it has the focus.
      if (picture instanceof SitePlayer) picture.play()
      else if (picture instanceof HTMLVideoElement) {
        if (picture.paused) picture.play().catch(() => {})
        else picture.pause()
      }
    }
  }
  dialog.append(exit)
  closeOnBackdrop(dialog, close)
  dialog.onclose = () => {
    window.removeEventListener('popstate', close)
    dialog.querySelectorAll('video').forEach(unload)
    dialog.remove()
    // Leave the gallery at the picture last looked at.
    if (strip?.isConnected) showPicture(stills[index])
  }
  window.addEventListener('popstate', close)
  document.body.append(dialog)
  dialog.showModal()
  // The dialog itself takes the focus, so no control starts out highlighted.
  dialog.focus()
  show(index, true)
}
