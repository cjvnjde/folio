import { useEffectEvent, useLayoutEffect, useState, type RefObject } from 'react'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import type { Entry } from '../../api'
import { LoadError } from '../../lib/lazyPart'
import type { SourceRange } from '../../markdown/passages'
import { buffer } from '../text/buffer'
import { imageTarget } from '../media/imageReference'
import type { EditorProps } from '../types'
import { drawEvent } from '../render/blockMenu'

const drawable = /\.(png|jpe?g|webp)$/i

// Point the picture's link at another file in one undoable edit. Find the
// link again if the note changed while the drawing dialog was open.
export function relinkPicture(
  view: EditorView,
  { doc, entries }: Pick<EditorProps, 'doc' | 'entries'>,
  range: SourceRange,
  path: string,
) {
  const source = view.state.field(buffer)
  let from = range.from
  if (source.text.slice(from, range.to) !== range.quote) {
    from = source.text.indexOf(range.quote)
    if (from < 0 || source.text.includes(range.quote, from + 1)) return false
  }
  const target = imageTarget(range.quote, doc.path, entries, drawable)
  if (!target) return false
  view.dispatch({
    changes: {
      from: source.cm(from),
      to: source.cm(from + range.quote.length),
      insert: target.replace(path),
    },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.draw',
  })
  return true
}

interface Drawing {
  range: SourceRange
  entry: Entry
  Annotator: typeof import('./Annotator').Annotator
}
interface Props {
  props: EditorProps
  // The element that the editor is in, where a picture asks to be drawn on.
  host: RefObject<HTMLElement | null>
  view: () => EditorView
}

export function PictureDrawing({ props, host, view }: Props) {
  const { doc, entries, onError } = props
  const [drawing, setDrawing] = useState<Drawing>()
  const start = useEffectEvent(async (range: SourceRange) => {
    const target = imageTarget(range.quote, doc.path, entries, drawable)
    if (!target) return onError('Only PNG, JPEG and WebP pictures stored in the vault can be drawn on.')
    try {
      // The tools load Fabric.js only when someone opens them.
      const { Annotator } = await import('./Annotator')
      setDrawing({ range, entry: target.entry, Annotator })
    } catch (error) {
      onError(new LoadError(error).message)
    }
  })
  useLayoutEffect(() => {
    const element = host.current!
    const listener = (event: Event) => void start((event as CustomEvent<SourceRange>).detail)
    element.addEventListener(drawEvent, listener)
    return () => element.removeEventListener(drawEvent, listener)
  }, [host])
  if (!drawing) return null
  const { range, entry, Annotator } = drawing
  const close = () => setDrawing(undefined)
  return (
    <Annotator
      key={range.from + range.quote}
      entry={entry}
      entries={entries}
      assetURL={props.assetURL}
      save={async (file) => {
        const saved = await props.onUpload(file)
        if (!relinkPicture(view(), props, range, saved.path))
          throw new Error(`The picture moved while you were drawing. The drawing is saved as ${saved.path}.`)
        close()
      }}
      restore={(original) => {
        if (!relinkPicture(view(), props, range, original.path))
          onError('The picture moved while you were drawing, so its link was not changed.')
        close()
      }}
      close={close}
    />
  )
}
