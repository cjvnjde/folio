import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Picture } from './drawing'
import { DrawingBoard, untouched } from './drawingBoard'
import type { Style } from './drawingTools'

/** Puts a drawing board into `host` once the picture is there. */
export function useBoard(
  dialog: RefObject<HTMLElement | null>,
  picture: Picture | undefined,
  { mode, color, width }: Style,
) {
  const host = useRef<HTMLDivElement>(null)
  const board = useRef<DrawingBoard>(null)
  const [state, setState] = useState(untouched)
  const create = useEffectEvent(
    (picture: Picture) =>
      new DrawingBoard(host.current!, dialog.current!, picture, { mode, color, width }, setState),
  )
  useLayoutEffect(() => {
    if (!picture) return
    const created = create(picture)
    board.current = created
    return () => {
      board.current = null
      created.destroy()
    }
  }, [picture])
  useEffect(() => board.current?.use({ mode, color, width }), [mode, color, width, picture])
  return { host, board, ...state }
}
