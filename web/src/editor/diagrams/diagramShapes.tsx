import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Arrow, Direction, Line, Shape } from './flowchart'

// What the toolbar and the menu of a diagram offer, with a small picture of each.

export const picture = (content: ReactNode) => (
  <svg className="diagram-picture" viewBox="0 0 34 22" aria-hidden="true">
    {content}
  </svg>
)

export interface Choice<Value extends string> {
  value: Value
  name: string
  face: ReactNode
}

/** The shapes of a box. The first ones have their own button. */
export const shapeChoices: Choice<Shape>[] = [
  { value: 'square', name: 'Box', face: picture(<rect x="3" y="4" width="28" height="14" />) },
  { value: 'round', name: 'Rounded', face: picture(<rect x="3" y="4" width="28" height="14" rx="5" />) },
  { value: 'diamond', name: 'Decision', face: picture(<path d="M17 1.5 30 11 17 20.5 4 11Z" />) },
  { value: 'circle', name: 'Circle', face: picture(<circle cx="17" cy="11" r="8.5" />) },
  { value: 'stadium', name: 'Pill', face: picture(<rect x="3" y="4" width="28" height="14" rx="7" />) },
  {
    value: 'cylinder',
    name: 'Database',
    face: picture(
      <path d="M7 5.5C7 3.6 11.5 2.5 17 2.5s10 1.1 10 3v11c0 1.9-4.5 3-10 3s-10-1.1-10-3ZM7 5.5c0 1.9 4.5 3 10 3s10-1.1 10-3" />,
    ),
  },
  { value: 'lean_right', name: 'Data', face: picture(<path d="M9 4h22l-6 14H3Z" />) },
  { value: 'hexagon', name: 'Hexagon', face: picture(<path d="M9 4h16l6 7-6 7H9l-6-7Z" />) },
  { value: 'subroutine', name: 'Subprocess', face: picture(<path d="M3 4h28v14H3ZM8 4v14M26 4v14" />) },
]
export const faceOf = (shape: string) =>
  (shapeChoices.find(({ value }) => value === shape) ?? shapeChoices[0]).face
export const quickShapes = shapeChoices.slice(0, 4)
/** The others, with the last one of those: a small toolbar has no room for it. */
export const moreShapes = shapeChoices.slice(3)

export const lineChoices: Choice<Exclude<Line, 'invisible'>>[] = [
  { value: 'normal', name: 'Solid', face: picture(<path d="M3 11h28" />) },
  { value: 'dotted', name: 'Dotted', face: picture(<path d="M3 11h28" strokeDasharray="2 4" />) },
  { value: 'thick', name: 'Thick', face: picture(<path d="M3 11h28" strokeWidth="4" />) },
]

type Ending = 'point' | 'open' | 'both' | 'circle' | 'cross'
export const endChoices: Choice<Ending>[] = [
  { value: 'point', name: 'Arrow', face: picture(<path d="M3 11h27M25 6.5l5.5 4.5-5.5 4.5" />) },
  { value: 'open', name: 'Line', face: picture(<path d="M3 11h28" />) },
  {
    value: 'both',
    name: 'Both ends',
    face: picture(<path d="M4 11h26M25 6.5l5.5 4.5-5.5 4.5M9 6.5 3.5 11 9 15.5" />),
  },
  {
    value: 'circle',
    name: 'Circle',
    face: picture(
      <>
        <path d="M3 11h20" />
        <circle cx="27" cy="11" r="3.5" />
      </>,
    ),
  },
  { value: 'cross', name: 'Cross', face: picture(<path d="M3 11h28M24 7l7 8M31 7l-7 8" />) },
]
export const endingOf = ({ head, both }: Arrow): Ending => (head === 'point' && both ? 'both' : head)
export const ending = (value: Ending): Pick<Arrow, 'head' | 'both'> =>
  value === 'both' ? { head: 'point', both: true } : { head: value, both: false }

/** The picture of an arrow as it is now: its line and its ends. */
export function ArrowPicture({ arrow }: { arrow: Arrow }) {
  const { line } = arrow
  const face = endChoices.find(({ value }) => value === endingOf(arrow))!.face
  return <span className={`diagram-line is-${line}`}>{face}</span>
}

/** The ways that Arrange can go. */
export const directionChoices: Choice<Direction>[] = [
  { value: 'LR', name: 'Left to right', face: <ArrowRight /> },
  { value: 'TB', name: 'Top to bottom', face: <ArrowDown /> },
  { value: 'RL', name: 'Right to left', face: <ArrowLeft /> },
  { value: 'BT', name: 'Bottom to top', face: <ArrowUp /> },
]
