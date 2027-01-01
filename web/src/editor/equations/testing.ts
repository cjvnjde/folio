import '../testing/testDom'
import { MathfieldElement } from 'mathlive'
import { vi } from 'vitest'
import { fits, toField, withMacros } from './equationLatex'

// For tests with a formula field: jsdom loads no fonts and scrolls nowhere.
MathfieldElement.fontsDirectory = null
vi.stubGlobal(
  'FontFace',
  class {
    load = async () => this
  },
)
Element.prototype.scroll = () => {}
Object.defineProperty(document, 'fonts', { value: Object.assign([], { add() {}, ready: Promise.resolve() }) })

/** Whether a field can show this LaTeX without losing any of it. */
export function fitsField(latex: string) {
  const field = new MathfieldElement()
  document.body.append(field)
  field.macros = withMacros(field.macros)
  field.setValue(toField(latex), { mode: 'math', silenceNotifications: true })
  const all = fits(latex, field)
  field.remove()
  return all
}
