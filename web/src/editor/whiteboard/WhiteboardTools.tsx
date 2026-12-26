import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import {
  Circle,
  Diamond,
  Eraser,
  Hand,
  Minimize2,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Redo2,
  Slash,
  Square,
  Trash2,
  Type,
  Undo2,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { keys } from '../../ui/shortcuts'
import { Choices, ShelfButton, Tool } from '../diagrams/CanvasTools'
import { picture, type Choice } from '../diagrams/diagramShapes'
import '../parts/toolbar.css'
import { keyTarget } from './whiteboardKeys'
import { inks, type Width } from './whiteboardInks'
import { restyle, styleOf, type Style } from './whiteboardStyle'

type Mode =
  | 'selection'
  | 'hand'
  | 'freedraw'
  | 'eraser'
  | 'rectangle'
  | 'ellipse'
  | 'diamond'
  | 'arrow'
  | 'line'
  | 'text'
type Item = [mode: Mode, name: string, key: string, icon: LucideIcon]
const groups: Item[][] = [
  [
    ['selection', 'Select', 'V', MousePointer2],
    ['hand', 'Move around', 'H', Hand],
  ],
  [
    ['freedraw', 'Pen', 'P', Pencil],
    ['eraser', 'Eraser', 'E', Eraser],
  ],
  [
    ['rectangle', 'Rectangle', 'R', Square],
    ['ellipse', 'Ellipse', 'O', Circle],
    ['diamond', 'Diamond', 'D', Diamond],
    ['arrow', 'Arrow', 'A', MoveUpRight],
    ['line', 'Line', 'L', Slash],
    ['text', 'Text', 'T', Type],
  ],
]
const toolKeys = groups.flatMap((group) => group.map(([, , key]) => key)).join('')

const line = (width: number, dashes?: string) =>
  picture(<path d="M4 11h26" strokeWidth={width} strokeDasharray={dashes} />)
const widthChoices: Choice<Width>[] = [
  { value: 'thin', name: 'Thin', face: line(1.5) },
  { value: 'medium', name: 'Medium', face: line(3) },
  { value: 'bold', name: 'Bold', face: line(5) },
]
const dashChoices: Choice<'solid' | 'dashed'>[] = [
  { value: 'solid', name: 'Solid', face: line(2) },
  { value: 'dashed', name: 'Dashed', face: line(2, '4 4.5') },
]
const fillChoices: Choice<'open' | 'filled'>[] = [
  { value: 'open', name: 'No fill', face: picture(<rect x="6" y="3" width="22" height="16" rx="3" />) },
  {
    value: 'filled',
    name: 'Filled',
    face: picture(<rect x="6" y="3" width="22" height="16" rx="3" fill="currentColor" fillOpacity="0.3" />),
  },
]
const lookChoices: Choice<'clean' | 'sketch'>[] = [
  { value: 'clean', name: 'Clean lines', face: picture(<path d="M5 17 29 5" />) },
  {
    value: 'sketch',
    name: 'Drawn by hand',
    face: picture(<path d="M4 15c3-9 6-9 7-3s4 5 6-1 5-6 6 0 4 3 7-3" />),
  },
]

// Excalidraw has no way to undo or delete from outside, except for its keys.
function press(page: HTMLElement, key: string, held: KeyboardEventInit = {}) {
  page
    .querySelector('.excalidraw')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...held }))
}
const mod = keys('Mod-z').includes('⌘') ? { metaKey: true } : { ctrlKey: true }

interface Shown {
  mode: string
  style: Style
  picked: boolean
  typing: boolean
  lost: boolean
}
function read(api: ExcalidrawImperativeAPI): Shown {
  const { activeTool, selectedElementIds, editingTextElement, scrolledOutside } = api.getAppState()
  return {
    mode: activeTool.type,
    style: styleOf(api),
    picked: Object.keys(selectedElementIds).length > 0,
    typing: !!editingTextElement,
    lost: scrolledOutside,
  }
}

/** Draws, and changes how things look, over a drawing that covers the page. */
export function WhiteboardTools({
  api,
  page,
  leave,
}: {
  api: ExcalidrawImperativeAPI
  page: HTMLElement
  leave: () => void
}) {
  const [{ mode, style, picked, typing, lost }, setShown] = useState(() => read(api))
  const [shelf, setShelf] = useState<'color' | 'style'>()
  useEffect(() => {
    const update = () =>
      setShown((before) => {
        const next = read(api)
        return JSON.stringify(before) === JSON.stringify(next) ? before : next
      })
    return api.onChange(update)
  }, [api])

  // Escape first ends what is going on in the drawing, and then closes it.
  useEffect(() => {
    const busy = picked || typing || mode !== 'selection'
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || typing || (!shelf && busy)) return
      event.preventDefault()
      event.stopPropagation()
      if (shelf) setShelf(undefined)
      else leave()
    }
    page.addEventListener('keydown', escape, { capture: true })
    return () => page.removeEventListener('keydown', escape, { capture: true })
  }, [page, leave, shelf, picked, typing, mode])

  useEffect(() => {
    const share = (event: KeyboardEvent) => {
      if (typing) return
      const target = keyTarget(event, toolKeys)
      if (target === 'drawing') return
      event.stopPropagation()
      if (target === 'nobody') return
      // The same key, but from the page around the drawing.
      if (!page.parentElement!.dispatchEvent(new KeyboardEvent('keydown', event))) event.preventDefault()
    }
    page.addEventListener('keydown', share, { capture: true })
    return () => page.removeEventListener('keydown', share, { capture: true })
  }, [page, typing])

  const set = (change: Partial<Style>) => restyle(api, change)
  const menu = (name: NonNullable<typeof shelf>, label: string, face: ReactNode) => (
    <ShelfButton
      name={label}
      face={face}
      isOpen={shelf === name}
      toggle={() => setShelf(shelf === name ? undefined : name)}
    />
  )
  return (
    <div className="whiteboard-top">
      <div className="whiteboard-tools">
        <div
          role="group"
          aria-label="Canvas tools"
          className="edit-tools"
          // The drawing keeps the focus, and with it its keys.
          onMouseDown={(event) => event.preventDefault()}
        >
          <div className="edit-row">
            {groups.map((group, index) => (
              <div key={index} className="whiteboard-group">
                {group.map(([value, name, key, Icon]) => (
                  <Tool
                    key={value}
                    name={`${name} (${key})`}
                    icon={<Icon />}
                    pressed={mode === value}
                    act={() => api.setActiveTool({ type: value })}
                  />
                ))}
              </div>
            ))}
            <div className="whiteboard-group">
              {menu('color', 'Color', <Swatch color={style.color} />)}
              {menu(
                'style',
                'Style',
                style.dashed
                  ? line(2, '4 4.5')
                  : widthChoices.find(({ value }) => value === style.width)!.face,
              )}
            </div>
            <div className="whiteboard-group">
              <Tool name={`Undo (${keys('Mod-z')})`} icon={<Undo2 />} act={() => press(page, 'z', mod)} />
              <Tool
                name={`Redo (${keys('Mod-Shift-z')})`}
                icon={<Redo2 />}
                act={() => press(page, 'z', { ...mod, shiftKey: true })}
              />
              <Tool name="Delete" icon={<Trash2 />} disabled={!picked} act={() => press(page, 'Delete')} />
            </div>
            <div className="whiteboard-group">
              <Tool name="Back to the note (Esc)" icon={<Minimize2 />} act={leave} />
            </div>
          </div>
          {shelf === 'color' && (
            <div key="color" className="edit-shelf diagram-shelf">
              <div role="group" aria-label="Color" className="diagram-choices">
                {inks.map(({ name, line: color }) => (
                  <Tool
                    key={color}
                    name={name}
                    icon={<Swatch color={color} />}
                    pressed={style.color === color}
                    act={() => set({ color })}
                  />
                ))}
              </div>
            </div>
          )}
          {shelf === 'style' && (
            <div key="style" className="edit-shelf diagram-shelf">
              <Choices
                label="Width"
                choices={widthChoices}
                chosen={style.width}
                pick={(width) => set({ width })}
              />
              <hr />
              <Choices
                label="Line"
                choices={dashChoices}
                chosen={style.dashed ? 'dashed' : 'solid'}
                pick={(value) => set({ dashed: value === 'dashed' })}
              />
              <hr />
              <Choices
                label="Fill"
                choices={fillChoices}
                chosen={style.filled ? 'filled' : 'open'}
                pick={(value) => set({ filled: value === 'filled' })}
              />
              <hr />
              <Choices
                label="Look"
                choices={lookChoices}
                chosen={style.sketch ? 'sketch' : 'clean'}
                pick={(value) => set({ sketch: value === 'sketch' })}
              />
            </div>
          )}
        </div>
      </div>
      {lost && (
        <button
          type="button"
          className="whiteboard-back"
          onClick={() =>
            api.setViewport({
              target: api.getSceneElements(),
              fit: 'scale-down',
              animation: true,
              // The bars at the top and bottom of the page.
              offsets: { top: 120, right: 32, bottom: 96, left: 32 },
            })
          }
        >
          Back to the drawing
        </button>
      )}
    </div>
  )
}

const Swatch = ({ color }: { color: string }) => (
  <span className="whiteboard-swatch" style={{ background: color }} />
)
