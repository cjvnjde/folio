import { expect, it } from 'vitest'

const files = import.meta.glob<string>('/src/**/*.css', { eager: true, import: 'default', query: '?raw' })

const plain = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** What stands in each `:has(…)`, with the ones inside of it. */
function insideHas(css: string) {
  return css
    .split(':has(')
    .slice(1)
    .map((rest, at, all) => {
      const text = [rest, ...all.slice(at + 1)].join(':has(')
      let depth = 1
      let end = 0
      while (depth && end < text.length) depth += { '(': 1, ')': -1 }[text[end++]] ?? 0
      return text.slice(0, end - 1)
    })
}

/** The styles that `wrong` finds something in, each with its file. */
const report = (wrong: (css: string) => string[]) =>
  Object.entries(files).flatMap(([file, css]) => wrong(plain(css)).map((found) => `${file}: ${found}`))

it('reads the styles', () => {
  expect(Object.keys(files)).toContain('/src/style.css')
  expect(insideHas('a:has(> b:not([style], :has(c)) d) e:has(f) {}')).toEqual([
    '> b:not([style], :has(c)) d',
    'c',
    'f',
  ])
})

// The browser then looks at the whole page again whenever one of these changes on any element.
// Swipes change them with each step, and every menu, message and sheet when it comes and goes.
// Give the element a class of its own instead.
it('asks in :has() for nothing that changes all the time', () => {
  const often = /\[(style|data-(starting-style|ending-style|swiping))\b/
  expect(report((css) => insideHas(css).filter((selector) => often.test(selector)))).toEqual([])
})

// Without an element in front, every element of the app has these styles, which makes each change
// of a style slower.
it('says where the marks of ::highlight() are', () => {
  expect(report((css) => css.match(/(?<=^|[,{};]\s*)::highlight\([^)]*\)/g) ?? [])).toEqual([])
})
