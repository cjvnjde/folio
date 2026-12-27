import { useState } from 'react'
import { flushSync } from 'react-dom'
import { Pipette } from 'lucide-react'
import { HexColorPicker } from 'react-colorful'
import { returnFocus } from '../../ui/takeFocus'
import { Tool as Button } from '../parts/ToolButtons'
import { colors, isOwn, toHex } from './colors'
import type { EditorState, PictureEditor } from './pictureEditor'

interface Props {
  editor: PictureEditor
  state: EditorState
}

const Circle = ({ color, name, editor, state }: Props & { color: string; name: string }) => (
  <Button
    name={name}
    className="picture-color"
    icon={<span style={{ background: color }} />}
    pressed={state.color === color}
    act={() => editor.paint({ color })}
  />
)

/** The colors that are always there, and one more circle for any other. */
export function Colors({ editor, state }: Props) {
  const own = isOwn(state.color)
  return (
    <div className="picture-colors">
      {colors.map(([color, name]) => (
        <Circle key={color} color={color} name={name} editor={editor} state={state} />
      ))}
      <button
        type="button"
        className="picture-color is-own"
        title="Own color"
        aria-label="Own color"
        aria-pressed={own}
        aria-expanded={state.mixing}
        onClick={() => editor.mix()}
      >
        <span>{own && <i style={{ background: state.color }} />}</span>
      </button>
    </div>
  )
}

/** Where any color can be mixed, typed, taken from the picture or used again. */
export function OwnColor({ editor, state }: Props) {
  const { color, last } = state
  return (
    <div className="edit-shelf picture-shelf">
      {/* A drag in the field leaves the focus where it was, such as in a text that is typed. */}
      <div onFocus={returnFocus}>
        <HexColorPicker
          color={color}
          onChange={editor.tryColor}
          onChangeEnd={(color) => editor.paint({ color })}
        />
      </div>
      <div className="edit-row">
        <Button
          name="Take a color from the picture"
          keys="I"
          icon={<Pipette />}
          act={() => editor.pick(true)}
        />
        <Code editor={editor} state={state} />
        {last.length > 0 && (
          <div className="picture-colors" role="group" aria-label="Last colors">
            {last.map((color) => (
              <Circle key={color} color={color} name={color} editor={editor} state={state} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** The color as #rrggbb. */
function Code({ editor, state }: Props) {
  const [typed, setTyped] = useState<string>()
  function keep() {
    const color = toHex(typed ?? '')
    setTyped(undefined)
    if (color) editor.paint({ color })
  }
  return (
    <input
      className="picture-code"
      title="Color code"
      aria-label="Color code"
      spellCheck={false}
      autoCapitalize="off"
      autoComplete="off"
      value={typed ?? state.color}
      onFocus={({ target }) => target.select()}
      onChange={({ target: { value } }) => {
        setTyped(value)
        const color = toHex(value)
        // Three digits can become six.
        if (color && value.trim().length > 5) editor.paint({ color })
      }}
      onBlur={keep}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        // Leaving the field keeps what is typed.
        if (event.key === 'Escape') flushSync(() => setTyped(undefined))
        editor.goOn()
      }}
    />
  )
}
