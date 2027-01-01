import type { MacroDictionary, MathfieldElement } from 'mathlive'
import { missing } from './equation'

// The formula field and the note don't write everything the same way. The field
// has commands of its own, which KaTeX and other Markdown apps can't read.

/** What the field shows for LaTeX of the note. */
export const toField = (source: string) => source.replace(/\\square(?![a-zA-Z])/g, '\\placeholder{}')

// What has parts that can't be left out, and what of that has two of them.
const pair = /\\(?:[dtc]?frac|[dt]?binom)$/
const needy =
  /(?:[_^]|\\(?:(?:[dtc]?frac|[dt]?binom)[^\\{}]?|sqrt(?:\[[^\]]*\])?|bar|hat|tilde|vec|d?dot|overline|underbrace))$/

const tokens = (latex: string) => latex.match(/\\[a-zA-Z]+|\\?[^]/g) ?? []

/**
 * Puts a box where a part is empty. The field leaves nothing behind when the last
 * character of a part is deleted, and the note says that something is missing.
 */
export function fillGaps(latex: string) {
  let text = ''
  // Where the groups begin that are open here, and the one that has just ended.
  const open: number[] = []
  let closed = { from: 0, to: -1 }
  for (const token of tokens(latex)) {
    if (token === '{') {
      const second = closed.to === text.length && pair.test(text.slice(0, closed.from))
      open.push(second ? closed.from : text.length)
    } else if (token === '}' && open.length) {
      const from = open.pop()!
      if (/(?<!\\)\{$/.test(text) && needy.test(text.slice(0, from))) text += missing
      closed = { from, to: text.length + 1 }
    }
    text += token
  }
  return text
}

/** How many parts of the field's LaTeX are empty, without a box to show it. */
export const countGaps = (latex: string) =>
  latex.trim() ? (fillGaps(latex).length - latex.length) / missing.length : 1

// Nothing can have two powers or two indices in LaTeX. The field gives it a second
// one when what was between them is deleted. That one gets an empty base.
function splitScripts(latex: string) {
  let text = ''
  // Which of the two the last thing has, at each level of groups.
  const levels = ['']
  let isScript = false
  for (const token of tokens(latex)) {
    if (token === '^' || token === '_') {
      if (levels.at(-1)!.includes(token)) {
        text += '{}'
        levels[levels.length - 1] = ''
      }
      levels[levels.length - 1] += token
      isScript = true
    } else if (token === '}') {
      if (levels.length > 1) levels.pop()
    } else if (token.trim()) {
      if (!isScript) levels[levels.length - 1] = ''
      isScript = false
      if (token === '{') levels.push('')
    }
    text += token
  }
  return text
}

/** What the note says for LaTeX of the field. */
export const fromField = (latex: string) =>
  splitScripts(fillGaps(latex))
    .replace(/\\placeholder(?:\[[^\]]*\])?\{[^{}]*\}/g, () => missing + ' ')
    // The space is only needed in front of a letter.
    .replace(/(\\square) +(?![a-zA-Z])/g, '$1')
    .replace(/\\differentialD(?![a-zA-Z]) ?/g, 'd')
    .replace(/\\exponentialE(?![a-zA-Z]) ?/g, 'e')
    .replace(/\\imaginaryI(?![a-zA-Z]) ?/g, 'i')
    .replace(/\\imaginaryJ(?![a-zA-Z]) ?/g, 'j')
    .replace(/\\doubleprime(?![a-zA-Z])/g, '\\prime\\prime')
    .replace(/\\m(left|right)(?![a-z])/g, '\\$1')
    .trim()

/** Adds commands that KaTeX knows and the field doesn't. */
export const withMacros = (macros: MacroDictionary): MacroDictionary => ({
  ...macros,
  dots: '\\ldots',
  dotsc: '\\ldots',
  dotsb: '\\cdots',
  dotsm: '\\cdots',
  dotsi: '\\cdots',
})

const unknown = /\\(?:differentialD|exponentialE|imaginary[IJ]|questeq|Colon|slash|twoheadrightarrowtail)/

/** Leaves out the shortcuts that write a command which KaTeX doesn't know. */
export const readable = <Shortcut extends string | { value: string }>(
  shortcuts: Readonly<Record<string, Shortcut>>,
) =>
  Object.fromEntries(
    Object.entries(shortcuts).filter(
      ([, shortcut]) => !unknown.test(typeof shortcut === 'string' ? shortcut : shortcut.value),
    ),
  )

// The field drops these or writes something else, some only once there is an edit.
const lost = [
  // Definitions and comments.
  /\\(?:g?def|(?:re)?newcommand|let|global)(?![a-zA-Z])/,
  /(?<!\\)(?:\\\\)*%/,
  // What makes bold letters italic as well.
  /\\(?:bm|boldsymbol)(?![a-zA-Z])\s*(?:\{(?:\\[a-zA-Z]+(?![a-zA-Z])|\\[^a-zA-Z]|[^a-zA-Z\\}])*)?[a-zA-Z]/,
  // Upright bold gets italic with a command in it, unless that is a power or an index.
  /\\mathbf\s*(?:\{(?:[^{}]|\{[^{}]*\})*?)?(?<![_^]\s*)\\[a-zA-Z]/,
  // A color or a font for all that follows, and the address of a link.
  /\\(?:color|bf|it|href)(?![a-zA-Z])/,
  // An equation in the equation, and the columns of a matrix that says how they are aligned.
  /\\begin\{equation\*?\}/,
  /\\begin\{[a-zA-Z]*matrix\*\}\s*\[/,
]

/** Whether the field, which has just got this LaTeX, can show it without losing any of it. */
export const fits = (source: string, field: Pick<MathfieldElement, 'errors'>) =>
  !lost.some((part) => part.test(source)) && !field.errors.length
