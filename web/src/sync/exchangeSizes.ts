import { changeSizes, getSizes } from '../api'
import {
  changeOf,
  joinSizes,
  keepSizeCursor,
  settleSizes,
  sizeCursor,
  takeSizes,
  waitingSizes,
  waitLonger,
} from './blockSizes'

// As many fit into one request.
const batch = 200

/**
 * Brings the sizes of blocks on this device and on the server together. For a size that was
 * chosen on two devices, the one that arrives last counts.
 */
export async function exchangeSizes(vaultId: string, signal: AbortSignal) {
  try {
    const known = sizeCursor(vaultId)
    const { sizes, cursor } = await getSizes(known ?? 0, signal)
    // The server can have an older state, after a backup was restored.
    const first = known === undefined || cursor < known
    // Without room on the device, the same is asked for again.
    if (first ? joinSizes(sizes) : takeSizes(sizes)) keepSizeCursor(vaultId, cursor)
    const waiting = waitingSizes()
    for (let i = 0; i < waiting.length; i += batch) {
      const some = waiting.slice(i, i + batch)
      await changeSizes(some.map(changeOf), signal)
      settleSizes(some)
    }
  } catch (error) {
    waitLonger()
    throw error
  }
}
