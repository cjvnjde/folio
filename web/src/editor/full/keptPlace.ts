import { isAway } from '../../lib/ownerActs'
import { keepState, readState, watchState } from '../../sync/appState'

// Where each file was left on any device: its page, slide, chapter or sheet, and how far down.

const keyOf = (id: string) => `paper:${id}`

/** Page 0 stands for a file that was never read. */
export function keptPlace(id: string): [page: number, down: number] {
  const place = readState(keyOf(id))
  if (!Array.isArray(place) || place.length !== 2 || !place.every(Number.isFinite)) return [0, 0]
  return place as [number, number]
}
/** The same for a file with so many parts, from 0. Nothing if it was never read or has fewer now. */
export function keptPart(id: string, count: number) {
  const [page, down] = keptPlace(id)
  return page >= 1 && page <= count ? { part: page - 1, down } : undefined
}
export const keepPlace = (id: string, page: number, down: number) =>
  keepState(keyOf(id), [page, Number(down.toFixed(3))])

/** Calls back when the owner reads on somewhere else. */
export const watchPlace = (id: string, goBack: () => void) =>
  watchState((key, by) => {
    if (key === keyOf(id) && by === 'device' && isAway()) goBack()
  })
