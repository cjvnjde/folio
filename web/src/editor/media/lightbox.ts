import { closeOnBackdrop } from '../../ui/backdrop'
import { fadeOut, openDialog } from '../../ui/dialogs'
import { keyboardClosed } from '../../ui/typing'
import { iconButton } from '../parts/blockTools'
import { travel } from '../parts/flight'
import { arrows, showPicture } from './reel'
import { firstFrame, isVideo, player, playSign, SitePlayer, stillLabel, unload, type Still } from './video'

// Show a picture over the page, or play it if it is a video. From a gallery,
// swipes, the arrows, the arrow keys and the thumbnails go through all of its
// pictures.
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
  // An image is in a button that magnifies it. A video has controls of its own.
  const magnify = (toggle: Element, large: boolean) => {
    toggle.classList.toggle('fr-magnified', large)
    toggle.setAttribute('aria-pressed', String(large))
  }
  const slides = pictures.map((picture) => {
    const slide = document.createElement('div')
    slide.className = 'fr-slide'
    if (picture instanceof HTMLImageElement) {
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.className = 'fr-zoomed'
      toggle.setAttribute('aria-label', 'Magnify image')
      toggle.onclick = () => {
        const before = picture.getBoundingClientRect()
        magnify(toggle, !toggle.classList.contains('fr-magnified'))
        travel(picture, before, picture.getBoundingClientRect(), slide)
      }
      magnify(toggle, false)
      toggle.append(picture)
      slide.append(toggle)
    } else slide.append(picture instanceof SitePlayer ? picture.element : picture)
    return slide
  })
  // The pictures stand side by side. A finger or a trackpad scrolls from one to
  // the next, and the browser stops at each.
  const track = document.createElement('div')
  track.className = 'fr-slides'
  track.append(...slides)
  let closeDialog = () => {}
  const close = () => {
    dialog.onclose = null
    window.removeEventListener('popstate', close)
    closeDialog()
    const videos = [...dialog.querySelectorAll('video')]
    videos.forEach((video) => video.pause())
    void fadeOut(dialog).then(() => videos.forEach(unload))
    // Leave the gallery at the picture last looked at.
    if (strip?.isConnected) showPicture(stills[index])
  }
  const exit = iconButton('Close preview', 'close', close)
  exit.classList.add('fr-close')
  dialog.append(track)
  let mark = (_behavior?: ScrollBehavior) => {}
  // A video that leaves the page pauses, and waits there for its next turn.
  const turn = (next: number, behavior?: ScrollBehavior) => {
    const last = pictures[index]
    if (next !== index) {
      if (last instanceof SitePlayer) last.stop()
      else if (last instanceof HTMLVideoElement) last.pause()
    }
    const focused = slides[index].contains(document.activeElement)
    index = next
    // The slides out of view take no focus, so it moves on with the picture.
    slides[index].inert = false
    if (focused)
      (slides[index].querySelector<HTMLElement>('.fr-zoomed') ?? dialog).focus({ preventScroll: true })
    slides.forEach((slide, i) => (slide.inert = i !== index))
    // A video loads once a swipe can bring it into view.
    for (const i of [index - 1, index, index + 1]) {
      const near = pictures[i]
      if (near instanceof HTMLVideoElement && !near.src) near.src = stills[i].src
    }
    const image = pictures[index] instanceof HTMLImageElement
    dialog.setAttribute('aria-label', stillLabel(stills[index]) || (image ? 'Image preview' : 'Video'))
    mark(behavior)
  }
  const control = (video: number) =>
    pictures.forEach((picture, i) => {
      if (picture instanceof HTMLVideoElement) picture.controls = i === video
    })
  // On the way to a chosen picture, the ones that pass by don't take its turn.
  let gliding = false
  // Once a picture has come to rest, the others are out of sight.
  const settle = () => {
    if (Math.abs(track.scrollLeft - slides[index].offsetLeft) > 2) return
    gliding = false
    control(index)
    for (const toggle of track.querySelectorAll('[inert] > .fr-magnified')) magnify(toggle, false)
  }
  const follow = () => {
    const next = Math.round((track.scrollLeft / track.scrollWidth) * slides.length)
    if (!gliding && next !== index && slides[next]) turn(next)
  }
  // Glides there like after a swipe, unless told otherwise.
  const show = (next: number, behavior?: ScrollBehavior) => {
    if (!slides[next]) return
    turn(next, behavior)
    gliding = true
    track.scrollTo({ left: slides[next].offsetLeft, behavior })
    settle()
  }
  // A finger or a trackpad takes over from there.
  const stop = () => {
    gliding = false
    follow()
  }
  for (const type of ['scrollend', 'touchstart', 'wheel'])
    track.addEventListener(type, stop, { passive: true })
  let rest = 0
  track.onscroll = () => {
    follow()
    // Chrome fits the controls of a video to the part in view, and leaves them
    // so. Without them a swipe shows only the picture.
    control(-1)
    clearTimeout(rest)
    rest = window.setTimeout(settle, 100)
  }
  if (pictures.length > 1) {
    dialog.classList.add('fr-lightbox-gallery')
    const count = document.createElement('span')
    count.className = 'fr-count'
    count.setAttribute('aria-live', 'polite')
    const { previous, next } = arrows((forward) => show(index + (forward ? 1 : -1)))
    const thumbs = document.createElement('div')
    thumbs.className = 'fr-thumbs'
    thumbs.setAttribute('role', 'group')
    thumbs.setAttribute('aria-label', 'Pictures in this gallery')
    const buttons = stills.map((one, i) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.setAttribute('aria-label', stillLabel(one) || `Picture ${i + 1}`)
      button.onclick = () => show(i)
      if (one instanceof HTMLVideoElement) button.append(firstFrame('', one.src), playSign())
      else {
        const small = copy(one)
        small.alt = ''
        button.append(small)
        if (isVideo(one)) button.append(playSign())
      }
      return button
    })
    thumbs.append(...buttons)
    mark = (behavior) => {
      const focused = document.activeElement
      count.textContent = `${index + 1} / ${pictures.length}`
      previous.hidden = !index
      next.hidden = index === pictures.length - 1
      buttons.forEach((button, i) => {
        if (i === index) button.setAttribute('aria-current', 'true')
        else button.removeAttribute('aria-current')
      })
      buttons[index].scrollIntoView({ block: 'nearest', inline: 'center', behavior })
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
    } else if (event.key === ' ' && event.target === dialog && isVideo(stills[index])) {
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
  closeOnBackdrop(dialog, close, (target) => slides.includes(target as HTMLDivElement))
  dialog.oncancel = (event) => {
    event.preventDefault()
    close()
  }
  // The browser may still close it on a repeated Escape.
  dialog.onclose = close
  window.addEventListener('popstate', close)
  document.body.append(dialog)
  // Closing gives the focus back, which would open the keyboard of a phone.
  if (keyboardClosed() && document.activeElement instanceof HTMLElement) document.activeElement.blur()
  closeDialog = openDialog(dialog)
  // The dialog itself takes the focus, so no control starts out highlighted.
  dialog.focus()
  show(index, 'instant')
  const picture = pictures[index]
  if (picture instanceof SitePlayer) picture.play()
  // Without permission to play, the controls are still there.
  else if (picture instanceof HTMLVideoElement) picture.play().catch(() => {})
}
