import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowLeft, CaretsToAxisDashedVertical, RotateCw, Trash2 } from 'lucide-react'
import { CropFrame } from '../ui/CropFrame'
import { rounded, sameBox, type Box } from '../ui/crop'
import { takeFocus } from '../ui/takeFocus'

// Large enough for the smallest part that anyone cuts out, and small enough for a phone.
const most = 1024
// The room around the picture lets the frame take in all of a wide one, or a margin.
const margin = 0.12

function sheet(side: number, draw: (context: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = side
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  draw(context)
  return canvas
}

/** A picture in the middle of a square, with the largest square of it in the frame. */
function framed({ naturalWidth, naturalHeight }: HTMLImageElement, picture: CanvasImageSource) {
  const longer = Math.max(naturalWidth, naturalHeight, 1)
  const scale = Math.min(1, (most * (1 - 2 * margin)) / longer)
  const width = Math.max(1, Math.round(naturalWidth * scale)),
    height = Math.max(1, Math.round(naturalHeight * scale))
  const side = Math.ceil(Math.max(width, height) / (1 - 2 * margin))
  const x = Math.round((side - width) / 2),
    y = Math.round((side - height) / 2)
  const kept = Math.min(width, height)
  const box = { x: (side - kept) / 2, y: (side - kept) / 2, width: kept, height: kept }
  return { canvas: sheet(side, (context) => context.drawImage(picture, x, y, width, height)), box }
}

/** Cuts a square out of a picture, in the popup of the icons. */
export function IconEditor({
  picture,
  accept,
  back,
  remove,
  notes = [],
}: {
  picture: HTMLImageElement
  /** Without a canvas, the picture stays as it is. */
  accept: (canvas?: HTMLCanvasElement, part?: Box) => void
  back: () => void
  /** Takes it away from the owner's icons, unless notes have it. */
  remove?: () => void
  notes?: string[]
}) {
  const [first] = useState(() => framed(picture, picture))
  const [{ canvas, box }, setShown] = useState(first)
  const side = canvas.width
  const root = useRef<HTMLDivElement>(null)
  // The arrow keys move the frame at once.
  useEffect(() => takeFocus(root.current?.querySelector<HTMLElement>('.crop-frame')), [])
  const place = useCallback((host: HTMLElement | null) => host?.replaceChildren(canvas), [canvas])
  const turn = () =>
    setShown({
      canvas: sheet(side, (context) => {
        context.translate(side, 0)
        context.rotate(Math.PI / 2)
        context.drawImage(canvas, 0, 0)
      }),
      box: { ...box, x: side - box.y - box.height, y: box.x },
    })
  const mirror = () =>
    setShown({
      canvas: sheet(side, (context) => {
        context.translate(side, 0)
        context.scale(-1, 1)
        context.drawImage(canvas, 0, 0)
      }),
      box: { ...box, x: side - box.x - box.width },
    })
  function done() {
    const same = canvas === first.canvas && sameBox(box, first.box)
    // A picture that isn't square changes anyway.
    if (same && picture.naturalWidth === picture.naturalHeight) accept()
    else accept(canvas, rounded(box, { width: side, height: side }))
  }
  function keys(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.target instanceof HTMLButtonElement) return
    event.preventDefault()
    done()
  }
  const used = notes.length > 1 ? `${notes.length} notes have it` : notes.length ? `“${notes[0]}” has it` : ''
  return (
    <div className="icon-editor" ref={root} onKeyDown={keys}>
      <div className="icon-editor-head">
        <button aria-label="Back to all icons" title="Back to all icons" onClick={back}>
          <ArrowLeft size={16} />
        </button>
        <strong>Edit icon</strong>
      </div>
      <div className="icon-canvas">
        <div className="icon-sheet">
          <div ref={place} />
          <CropFrame
            area={{ width: side, height: side }}
            box={box}
            ratio={1}
            change={(box) => setShown({ canvas, box })}
            keep={() => {}}
          />
        </div>
      </div>
      <div className="icon-footer" role="group" aria-label="Icon actions">
        <button title="Turn" aria-label="Turn" onClick={turn}>
          <RotateCw size={17} />
        </button>
        <button title="Mirror" aria-label="Mirror" onClick={mirror}>
          <CaretsToAxisDashedVertical size={17} />
        </button>
        {remove && (
          <button
            className="danger"
            title={used ? `Can’t be deleted: ${used}` : 'Delete from your icons'}
            aria-label="Delete from your icons"
            disabled={!!used}
            onClick={remove}
          >
            <Trash2 size={17} />
          </button>
        )}
        <button className="primary" onClick={done}>
          Use icon
        </button>
      </div>
    </div>
  )
}
