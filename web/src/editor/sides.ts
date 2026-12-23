import type { Dir, Side } from '@mermaid-js/core/layout'

// The sides of the boxes in a flowchart, for its layout and for its canvas.

export type { Side }
/** The sides of the boxes that single arrows are held to while the diagram is edited. */
export type Sides = Record<string, { source?: Side; target?: Side }>

export const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const
/** The side that the arrows of a direction start from. */
export const ahead: Record<Dir, Side> = { LR: 'right', RL: 'left', TB: 'bottom', BT: 'top' }
/** The way out of a box on each side. */
export const steps: Record<Side, [number, number]> = {
  right: [1, 0],
  left: [-1, 0],
  bottom: [0, 1],
  top: [0, -1],
}
