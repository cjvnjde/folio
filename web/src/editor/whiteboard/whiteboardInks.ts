import type { ShapeColor } from '../../api'

/** The colors of lines, each with a light one for the inside. Excalidraw has the same ones. */
export const inks = [
  { id: 'default', name: 'Default', line: '#1e1e1e', fill: '#e9ecef' },
  { id: 'red', name: 'Red', line: '#e03131', fill: '#ffc9c9' },
  { id: 'orange', name: 'Orange', line: '#f08c00', fill: '#ffec99' },
  { id: 'green', name: 'Green', line: '#2f9e44', fill: '#b2f2bb' },
  { id: 'blue', name: 'Blue', line: '#1971c2', fill: '#a5d8ff' },
  { id: 'purple', name: 'Purple', line: '#6741d9', fill: '#d0bfff' },
] as const satisfies { id: ShapeColor; name: string; line: string; fill: string }[]
export const fillOf = (line: string) => (inks.find((ink) => ink.line === line) ?? inks[0]).fill
/** The inside of a shape that isn't filled. */
export const none = 'transparent'

export const widths = ['thin', 'medium', 'bold'] as const
export type Width = (typeof widths)[number]
