import { ChevronDown, CodeXml } from 'lucide-react'
import { MathSpanElement } from 'mathlive'
import { useState, useSyncExternalStore } from 'react'
import type { EquationEditor, Resize } from './equationEditor'
import { basics, matrices, menus, type Part } from './equationSymbols'

const sizes: [Resize, string][] = [
  ['addRowAfter', '+ Row'],
  ['addColumnAfter', '+ Column'],
  ['removeRow', '− Row'],
  ['removeColumn', '− Column'],
]

// How a part looks on its button, with boxes for what goes into it. MathLive only draws in an
// element of its own. That one waits until it is in sight, and the styles of the page end at it, so
// only its picture goes into the page.
const faces = new Map<string, string>()
function face(latex: string) {
  let html = faces.get(latex)
  if (!html) {
    const drawn = new MathSpanElement()
    drawn.textContent = latex
      .replace('\\text{#?}', '\\text{abc}')
      .replace(/#[@?]/g, '\\square ')
      .replace(/^\\(frac|binom)/, '\\d$1')
      .replace(/^\\(sum|prod|bigcup|bigcap)/, '\\$1\\nolimits')
    drawn.render()
    html = drawn.shadowRoot?.querySelector('[part=render]')?.innerHTML ?? ''
    faces.set(latex, html)
  }
  return { __html: html }
}

/** The parts of a formula that a keyboard doesn't have, below the open equation. */
export function EquationTools({ editor }: { editor: EquationEditor }) {
  const { latex, visual, words, matrix } = useSyncExternalStore(editor.subscribe, editor.getState)
  const [open, setOpen] = useState<string>()
  const menu = menus.find((one) => one.name === open)
  const source = latex ? 'Hide LaTeX' : 'Show LaTeX'

  const key = ({ latex: part, name }: Part) => (
    <button
      key={name}
      type="button"
      className={
        part.startsWith('\\frac')
          ? 'is-tall'
          : /^\\(?:binom|begin|underbrace)/.test(part)
            ? 'is-large'
            : undefined
      }
      title={name}
      aria-label={name}
      aria-pressed={name === 'Text' ? words : undefined}
      onClick={() => editor.insert(part)}
      dangerouslySetInnerHTML={face(part)}
    />
  )
  return (
    <div
      role="group"
      aria-label="Equation tools"
      className="edit-tools equation-tools"
      // Pressing a button leaves the caret in the formula.
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="edit-row">
        {basics.map(key)}
        <hr />
        {menus.map(({ name, face: picture }) => (
          <button
            key={name}
            type="button"
            className="edit-menu"
            title={name}
            aria-label={name}
            aria-expanded={name === open}
            onClick={() => setOpen(name === open ? undefined : name)}
          >
            <span dangerouslySetInnerHTML={face(picture)} />
            <ChevronDown />
          </button>
        ))}
        <hr />
        <button
          type="button"
          title={visual ? source : 'This equation can only be edited as LaTeX'}
          aria-label={source}
          aria-pressed={latex}
          disabled={!visual}
          onClick={() => editor.toggleLatex()}
        >
          <CodeXml />
        </button>
      </div>
      {menu && (
        <div key={menu.name} className="edit-shelf">
          {menu.groups.map(({ name, parts }) => (
            <section key={name} aria-label={name}>
              <h3>{name}</h3>
              <div className="equation-grid">{parts.map(key)}</div>
              {name === matrices && (
                <div className="equation-sizes">
                  {sizes.map(([command, label]) => (
                    <button
                      key={command}
                      type="button"
                      disabled={!matrix}
                      onClick={() => editor.resize(command)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
