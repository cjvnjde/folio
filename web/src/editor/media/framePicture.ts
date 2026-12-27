import { dragFrame } from '../parts/partFrames'

/**
 * Lets the owner draw a frame around a detail of a picture. Escape, or a press anywhere else, ends
 * that without one.
 */
export async function framePicture(picture: HTMLElement) {
  const ended = new AbortController()
  const { signal } = ended
  const area = document.createElement('span')
  area.className = 'fr-framing is-framing'
  picture.append(area)
  try {
    return await new Promise<Awaited<ReturnType<typeof dragFrame>>>((done) => {
      signal.addEventListener('abort', () => done(undefined))
      const options = { capture: true, signal }
      document.addEventListener(
        'keydown',
        (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          ended.abort()
        },
        options,
      )
      document.addEventListener(
        'pointerdown',
        (event) => {
          if (event.target !== area) return ended.abort()
          event.preventDefault()
          event.stopPropagation()
          void dragFrame(area, event, signal).then((frame) => frame && done(frame))
        },
        options,
      )
      // The picture isn't selected or moved meanwhile.
      for (const type of ['mousedown', 'click', 'dblclick', 'touchstart'])
        area.addEventListener(type, (event) => event.stopPropagation())
    })
  } finally {
    ended.abort()
    // The click that comes after the drag still belongs to it.
    setTimeout(() => area.remove())
  }
}
