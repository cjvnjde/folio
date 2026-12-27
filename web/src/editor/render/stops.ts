// Widths where a drag holds for a moment, so that several pictures can get the same one. They
// don't attract: the edge follows the pointer up to a stop and only holds once it is there.

/** A drag as far as it got. */
export interface Hold {
  /** The size that shows. */
  size: number
  /** The stop where it holds. */
  stop?: number
  /** The size that the pointer asks for, and when it did. */
  asked: number
  time: number
  /** How fast the pointer goes, in pixels per millisecond. */
  speed: number
  /** How far the size is behind the pointer since it was held. */
  behind: number
}

export const beginHold = (size: number, time: number): Hold => ({
  size: Math.round(size),
  asked: size,
  time,
  speed: 0,
  behind: 0,
})

// How far a slow drag has to go on until a stop lets go of it.
const REACH = 16
// At this speed, nothing holds a drag.
const FAST = 1.2
// A hand is not even. This many milliseconds back still count.
const RECENT = 60

/** How far a drag this fast has to go on until a stop lets go of it. */
export const reachAt = (speed: number) => REACH * Math.max(0, 1 - speed / FAST)

/** Goes on with a drag to the size that the pointer asks for now. */
export function goOn(hold: Hold, asked: number, time: number, stops: number[]): Hold {
  const moved = Math.abs(asked - hold.asked)
  const passed = Math.max(1, time - hold.time)
  const speed = hold.speed + (moved / passed - hold.speed) * (1 - Math.exp(-passed / RECENT))
  const reach = reachAt(speed)
  const now = { asked, time, speed }
  let { behind } = hold
  if (hold.stop !== undefined) {
    const over = asked - behind - hold.stop
    if (Math.abs(over) < reach) return { ...hold, ...now }
    // It goes on from the stop, never further at once than the pointer went.
    behind += Math.sign(over) * Math.max(reach, Math.abs(over) - moved)
  }
  // Every pixel makes up for half a one, so the size never goes against the pointer.
  else behind -= Math.sign(behind) * Math.min(Math.abs(behind), moved / 2)
  const from = hold.size
  const size = Math.round(asked - behind)
  const way = Math.sign(size - from)
  const [stop] = stops
    .map(Math.round)
    .filter((one) => (one - from) * way > 0 && (size - one) * way >= 0 && Math.abs(size - one) < reach)
    .sort((a, b) => (a - b) * way)
  return { ...now, behind, size: stop ?? size, stop }
}

// From this far away, a stop shows.
const SEEN = 140

/**
 * The stops to show on the way: the next one on each side, and the one where the drag is. Each
 * has how close it is, from 0 to 1, so that it comes up slowly.
 */
export function stopsNear({ size }: Pick<Hold, 'size'>, stops: number[]) {
  const next = [
    Math.max(...stops.filter((one) => one < size)),
    Math.min(...stops.filter((one) => one > size)),
    ...stops.filter((one) => one === size),
  ]
  const near = next.map((stop) => [stop, 1 - Math.abs(stop - size) / SEEN] as const)
  return new Map(near.filter(([, close]) => close > 0))
}

const shares = [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4, 1]

/** Where a drag holds: at parts of the width of the text, and at the widths of other pictures. */
export const stopsFor = (text: number, others: number[]) => [
  ...new Set([...shares.map((share) => share * text), ...others].map(Math.round).filter(Boolean)),
]
