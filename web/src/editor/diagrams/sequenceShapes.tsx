import { picture, type Choice } from './diagramShapes'
import type { End, FrameKind, Message, Stroke } from './sequence'
import type { Picked } from './sequenceStage'

// What the toolbar and the menu of a sequence diagram offer, with a small picture of each.

/** How someone is drawn. The first two have their own button. */
export const personChoices: Choice<string>[] = [
  { value: 'box', name: 'Box', face: picture(<rect x="3" y="4" width="28" height="14" rx="2" />) },
  {
    value: 'actor',
    name: 'Person',
    face: picture(
      <>
        <circle cx="17" cy="4.5" r="2.8" />
        <path d="M17 7.5v7M11 10h12M17 14.5l-4.5 6M17 14.5l4.5 6" />
      </>,
    ),
  },
  {
    value: 'database',
    name: 'Database',
    face: picture(
      <path d="M8 5.5C8 3.6 12 2.5 17 2.5s9 1.1 9 3v11c0 1.9-4 3-9 3s-9-1.1-9-3ZM8 5.5c0 1.9 4 3 9 3s9-1.1 9-3" />,
    ),
  },
  {
    value: 'queue',
    name: 'Queue',
    face: picture(
      <path d="M7 4h20c2 0 3.5 3 3.5 7S29 18 27 18H7c-2 0-3.5-3-3.5-7S5 4 7 4ZM27 4c-2 0-3.5 3-3.5 7s1.5 7 3.5 7" />,
    ),
  },
]
export const faceOf = (kind: string) =>
  (personChoices.find(({ value }) => value === kind) ?? personChoices[0]).face

export const strokeChoices: Choice<Stroke>[] = [
  { value: 'solid', name: 'Solid', face: picture(<path d="M3 11h28" />) },
  { value: 'dotted', name: 'Dotted', face: picture(<path d="M3 11h28" strokeDasharray="2 4" />) },
]
export const messageEnds: Choice<End>[] = [
  {
    value: 'arrow',
    name: 'Arrow',
    face: picture(
      <>
        <path d="M3 11h22" />
        <path d="M24 6.5 31 11l-7 4.5Z" fill="currentColor" />
      </>,
    ),
  },
  { value: 'async', name: 'Open arrow', face: picture(<path d="M3 11h27M25 6.5l5.5 4.5-5.5 4.5" />) },
  {
    value: 'both',
    name: 'Both ends',
    face: picture(<path d="M4 11h26M25 6.5l5.5 4.5-5.5 4.5M9 6.5 3.5 11 9 15.5" />),
  },
  { value: 'line', name: 'Line', face: picture(<path d="M3 11h28" />) },
  { value: 'cross', name: 'Cross', face: picture(<path d="M3 11h28M24 7l7 8M31 7l-7 8" />) },
]
/** The picture of a message as it is now: its line and its ends. */
export function MessagePicture({ message: { stroke, end } }: { message: Message }) {
  const { face } = messageEnds.find(({ value }) => value === end)!
  return <span className={`diagram-line is-${stroke}`}>{face}</span>
}

/** What takes away each kind of part. What is in a frame stays. */
export const removals: Record<Picked['kind'], string> = {
  person: 'Delete person',
  message: 'Delete message',
  note: 'Delete note',
  frame: 'Ungroup',
  section: 'Delete part',
}
export const numbersName = (isShown: boolean) => (isShown ? 'Hide numbers' : 'Show numbers')

/** The frames, in words: no picture says what they mean. */
export const frameNames: Record<FrameKind, string> = {
  loop: 'Loop',
  alt: 'Either or',
  opt: 'Optional',
  par: 'At the same time',
  critical: 'Critical',
  break: 'Stop',
}
export const frameChoices = (Object.keys(frameNames) as FrameKind[]).map((value) => ({
  value,
  name: frameNames[value],
}))
