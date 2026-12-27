import {
  ArrowUpRight,
  Circle,
  Crop,
  Highlighter,
  MousePointer2,
  Pencil,
  Slash,
  Square,
  Type,
  ZoomIn,
  type LucideIcon,
} from 'lucide-react'

export type Shape = 'line' | 'arrow' | 'rect' | 'ellipse'
export type Mode = 'select' | 'pen' | 'marker' | Shape | 'text' | 'crop' | 'zoom'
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
export const crop: Tool = { mode: 'crop', label: 'Crop and turn', key: 'C', icon: Crop }
export const zoom: Tool = { mode: 'zoom', label: 'Zoom and move', key: 'Z', icon: ZoomIn }
export const tools = [select, ...pens, ...shapes, text, crop, zoom]
/** Whether the tool draws, writes or changes marks. The others have a row of their own. */
export const isForMarks = (mode: Mode) => mode !== 'crop' && mode !== 'zoom'
export const isShape = (mode: Mode): mode is Shape => shapes.some((tool) => tool.mode === mode)

/** The shapes that a crop can keep, as width to height. A high one has them the other way round. */
export const ratios = { Free: 0, '1 : 1': 1, '4 : 3': 4 / 3, '3 : 2': 3 / 2, '16 : 9': 16 / 9 }
export type Ratio = keyof typeof ratios
