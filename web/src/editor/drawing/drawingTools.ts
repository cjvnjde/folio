import {
  ArrowUpRight,
  Circle,
  Highlighter,
  MousePointer2,
  Pencil,
  Slash,
  Square,
  Type,
  type LucideIcon,
} from 'lucide-react'

export type Shape = 'line' | 'arrow' | 'rect' | 'ellipse'
export type Mode = 'select' | 'pen' | 'marker' | Shape | 'text'
export interface Tool {
  mode: Mode
  label: string
  key: string
  icon: LucideIcon
}
/** What the pointer does on the picture. */
export interface Style {
  mode: Mode
  color: string
  width: number
}

export const select: Tool = { mode: 'select', label: 'Select and move', key: 'V', icon: MousePointer2 }
export const pens: Tool[] = [
  { mode: 'pen', label: 'Pen', key: 'P', icon: Pencil },
  { mode: 'marker', label: 'Highlighter', key: 'H', icon: Highlighter },
]
export const shapes: Tool[] = [
  { mode: 'line', label: 'Line', key: 'L', icon: Slash },
  { mode: 'arrow', label: 'Arrow', key: 'A', icon: ArrowUpRight },
  { mode: 'rect', label: 'Rectangle', key: 'R', icon: Square },
  { mode: 'ellipse', label: 'Ellipse', key: 'O', icon: Circle },
]
export const text: Tool = { mode: 'text', label: 'Text', key: 'T', icon: Type }
export const tools = [select, ...pens, ...shapes, text]
export const isShape = (mode: Mode): mode is Shape => shapes.some((tool) => tool.mode === mode)
