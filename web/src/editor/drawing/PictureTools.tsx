import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { Menu } from '@base-ui/react/menu'
import {
  Check,
  ChevronDown,
  CaretsToAxisDashedVertical,
  Maximize2,
  Minimize2,
  Redo2,
  RotateCcw,
  RotateCw,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { CropFrame } from '../../ui/CropFrame'
import { MenuPopup, MenuRoot } from '../../ui/MenuPopup'
import { keys } from '../../ui/shortcuts'
import { Tool as Button } from '../parts/ToolButtons'
import { colors, sizes } from './drawing'
import { crop, pens, ratios, select, shapes, text, tools, type Ratio, type Tool } from './drawingTools'
import type { PictureEditor } from './pictureEditor'

const useEditor = (editor: PictureEditor) => useSyncExternalStore(editor.subscribe, editor.getState)

/** The frame over the picture while it is cropped. */
export function CropLayer({ editor }: { editor: PictureEditor }) {
  const { mode } = useEditor(editor)
  if (mode !== 'crop') return null
  return (
    <CropFrame
      area={editor.board.area}
      box={editor.cropped}
      ratio={editor.ratio}
      change={editor.dragCrop}
      keep={editor.keepCrop}
    />
  )
}

/** The toolbar of the open picture: the tools, and below them what the current one can do. */
export function PictureTools({ editor }: { editor: PictureEditor }) {
  const state = useEditor(editor)
  const { mode, pen, shape, big, fits, message, failed } = state
  const { board } = editor
  const tool = ({ mode: value, label, key, icon: Icon }: Tool) => (
    <Button
      key={value}
      name={label}
      keys={key}
      icon={<Icon />}
      pressed={mode === value}
      act={() => editor.choose(value)}
    />
  )
  // The button of the pens, or of the shapes, has the one that was used last.
  const last = (kind: string) => tool(tools.find((one) => one.mode === kind)!)
  return (
    <div
      role="group"
      aria-label="Picture tools"
      className="edit-tools"
      // Pressing a button leaves the text and the selection as they are.
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
      onKeyDown={(event) => editor.press(event.nativeEvent)}
    >
      <div className="edit-row">
        {tool(select)}
        {last(pen)}
        {last(shape)}
        {tool(text)}
        {tool(crop)}
        <hr />
        <Button
          name="Undo"
          keys={keys('Mod-z')}
          icon={<Undo2 />}
          disabled={!state.canUndo}
          act={() => board.undo()}
        />
        <Button
          name="Redo"
          keys={keys('Mod-Shift-z')}
          icon={<Redo2 />}
          disabled={!state.canRedo}
          act={() => board.redo()}
        />
        <Button
          name="Delete selected"
          keys="⌫"
          icon={<Trash2 />}
          disabled={!state.selected}
          act={() => board.remove()}
        />
        <Button
          name="Back to the original"
          icon={<RotateCcw />}
          disabled={!state.edited}
          act={() => board.restore()}
        />
        <span className="edit-space" />
        {fits && (
          <Button
            name={big ? 'Fit picture' : 'Expand picture'}
            icon={big ? <Minimize2 /> : <Maximize2 />}
            act={editor.expand}
          />
        )}
        <Button name="Discard changes" icon={<X />} act={editor.drop} />
        <Button name="Done" keys="Enter" className="picture-done" icon={<Check />} act={editor.leave} />
      </div>
      {message && (
        <p className="picture-message" role={failed ? 'alert' : 'status'}>
          {message}
        </p>
      )}
      <div className="edit-row picture-options">
        {mode === 'crop' ? (
          <CropOptions editor={editor} />
        ) : (
          <>
            {pens.some((one) => one.mode === mode) && <Kinds>{pens.map(tool)}</Kinds>}
            {shapes.some((one) => one.mode === mode) && <Kinds>{shapes.map(tool)}</Kinds>}
            {sizes.map(([name], index) => (
              <Button
                key={name}
                name={name}
                icon={<span className="picture-line" style={{ height: 2 + index * 2 }} />}
                pressed={state.size === index}
                act={() => editor.paint({ size: index })}
              />
            ))}
            <hr />
            <div className="picture-colors">
              {colors.map(([value, name]) => (
                <Button
                  key={value}
                  name={name}
                  className="picture-color"
                  icon={<span style={{ background: value }} />}
                  pressed={state.color === value}
                  act={() => editor.paint({ color: value })}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

const Kinds = ({ children }: { children: ReactNode }) => (
  <>
    {children}
    <hr />
  </>
)

function CropOptions({ editor }: { editor: PictureEditor }) {
  const { ratio } = editor.getState()
  const { board } = editor
  return (
    <>
      <MenuRoot>
        <Menu.Trigger className="edit-menu has-name" title="Shape">
          {ratio}
          <ChevronDown />
        </Menu.Trigger>
        <MenuPopup
          label="Shape"
          layer="folio-diagram-layer z-50"
          align="start"
          sideOffset={9}
          finalFocus={() => {
            editor.focus()
            return false
          }}
        >
          <Menu.RadioGroup value={ratio} onValueChange={(next: Ratio) => editor.setRatio(next)}>
            {(Object.keys(ratios) as Ratio[]).map((name) => (
              <Menu.RadioItem key={name} value={name} closeOnClick>
                <span>{name}</span>
                <Menu.RadioItemIndicator>
                  <Check size={15} />
                </Menu.RadioItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </MenuPopup>
      </MenuRoot>
      <hr />
      <Button name="Turn" icon={<RotateCw />} act={board.turn} />
      <Button name="Mirror" icon={<CaretsToAxisDashedVertical />} act={board.mirror} />
      <hr />
      <Width editor={editor} />
    </>
  )
}

/** How many pixels wide the picture is saved. It never gets more than it has. */
function Width({ editor }: { editor: PictureEditor }) {
  const { layout, draft } = editor.getState()
  const [typed, setTyped] = useState<string>()
  const most = Math.round(editor.cropped.width)
  const width = Math.min((!draft && layout.width) || most, most)
  function keep() {
    if (typed === undefined) return
    setTyped(undefined)
    editor.board.crop({ width: Number(typed) || undefined })
  }
  return (
    <label className="picture-width">
      <input
        inputMode="numeric"
        title="Width in pixels"
        aria-label="Width in pixels"
        value={typed ?? width}
        onChange={({ target }) => setTyped(target.value.replace(/\D/g, '').slice(0, 5))}
        onBlur={keep}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape') setTyped(undefined)
          else keep()
          editor.focus()
        }}
      />
      px
    </label>
  )
}
