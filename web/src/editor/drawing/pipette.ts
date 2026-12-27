import { outline } from './drawing'

// How many pixels the glass shows in each direction, and how large.
const cells = 9
const zoom = 12
const middle = (cells - 1) / 2
/** How far the glass is above a finger, which would cover it. */
const LIFT = 84

/**
 * Takes a color from the picture where it is pressed. A glass shows the pixels around the pointer.
 * Browsers have a pipette of their own, but not Safari, Firefox or a phone.
 */
export class Pipette {
  private readonly layer = document.createElement('div')
  private readonly glass = document.createElement('canvas')
  private copy?: CanvasRenderingContext2D
  private color = ''

  constructor(
    stage: HTMLElement,
    /** What the glass can cover, beside the picture. */
    private readonly page: HTMLElement,
    private readonly paint: () => HTMLCanvasElement,
    take: (color: string) => void,
  ) {
    const { layer, glass } = this
    layer.className = 'picture-pipette'
    glass.className = 'picture-glass'
    glass.width = glass.height = cells * zoom
    glass.hidden = true
    stage.append(layer)
    page.append(glass)
    const follow = (event: PointerEvent) =>
      this.look(event.clientX, event.clientY, event.pointerType === 'touch' ? LIFT : 0)
    layer.addEventListener('pointerdown', follow)
    layer.addEventListener('pointermove', follow)
    layer.addEventListener('pointerup', (event) => {
      if (event.button !== 0) return
      follow(event)
      take(this.color)
    })
    for (const type of ['pointerleave', 'pointercancel'])
      layer.addEventListener(type, () => (glass.hidden = true))
    // Without a mouse there is nothing to follow yet.
    if (matchMedia('(hover: hover)').matches) return
    const { left, top, width, height } = layer.getBoundingClientRect()
    this.look(left + width / 2, top + height / 2, 0)
  }

  /** The picture looks different now. */
  refresh() {
    this.copy = undefined
  }

  destroy() {
    this.layer.remove()
    this.glass.remove()
  }

  // Reading from the canvas itself would make it slow to draw on.
  private read() {
    const source = this.paint()
    const canvas = document.createElement('canvas')
    canvas.width = source.width
    canvas.height = source.height
    const copy = canvas.getContext('2d', { willReadFrequently: true })!
    // Where the picture lets the page through, that is the color.
    copy.fillStyle = getComputedStyle(this.page).getPropertyValue('--bg').trim() || '#ffffff'
    copy.fillRect(0, 0, source.width, source.height)
    copy.drawImage(source, 0, 0)
    return copy
  }

  private look(left: number, top: number, lift: number) {
    const { layer, glass, page } = this
    const copy = (this.copy ??= this.read())
    const box = layer.getBoundingClientRect()
    const place = (at: number, pixels: number) => Math.max(0, Math.min(pixels - 1, Math.floor(at * pixels)))
    const x = place((left - box.left) / box.width, copy.canvas.width)
    const y = place((top - box.top) / box.height, copy.canvas.height)
    const channels = [...copy.getImageData(x, y, 1, 1).data].slice(0, 3)
    this.color = '#' + channels.map((value) => value.toString(16).padStart(2, '0')).join('')
    const pen = glass.getContext('2d')!
    pen.clearRect(0, 0, glass.width, glass.height)
    pen.imageSmoothingEnabled = false
    pen.drawImage(copy.canvas, x - middle, y - middle, cells, cells, 0, 0, glass.width, glass.height)
    pen.strokeStyle = outline(this.color)
    pen.lineWidth = 2
    pen.strokeRect(middle * zoom, middle * zoom, zoom, zoom)
    const around = page.getBoundingClientRect()
    glass.style.left = Math.max(box.left, Math.min(box.right, left)) - around.left + 'px'
    glass.style.top = Math.max(box.top, Math.min(box.bottom, top)) - around.top - lift + 'px'
    glass.style.color = this.color
    glass.hidden = false
  }
}
