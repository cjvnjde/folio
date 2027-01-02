import { markdownSupport } from './grammar'
import { headingSlugs } from './slugs'

export interface Heading {
  from: number
  level: number
  title: string
  slug: string
}
export function headings(text: string): Heading[] {
  const items: Heading[] = []
  const slug = headingSlugs()
  const tree = markdownSupport.language.parser.parse(text)
  tree.iterate({
    enter(node) {
      const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name)
      if (!match) return
      // Strip inline color/highlight markup tags so the outline and anchor slugs stay readable.
      let raw = ''
      let cursor = node.from
      tree.iterate({
        from: node.from,
        to: node.to,
        enter(inner) {
          if (
            inner.name !== 'TextColorMark' &&
            inner.name !== 'HighlightColorMark' &&
            inner.name !== 'HighlightMark'
          )
            return
          if (inner.from > cursor) raw += text.slice(cursor, inner.from)
          cursor = Math.max(cursor, inner.to)
        },
      })
      raw += text.slice(cursor, node.to)
      const title = raw
        .replace(/^#{1,6}[ \t]+/, '')
        .replace(/[ \t]+#+[ \t]*$/, '')
        .replace(/\r?\n[=-]+\s*$/, '')
        .trim()
      items.push({ from: node.from, level: Number(match[1]), title, slug: slug(title) })
    },
  })
  return items
}

/** UTF-16 offset of the start of a 1-based line in text. */
export function lineOffset(text: string, line: number): number {
  if (line <= 1 || !text) return 0
  let current = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      current++
      if (current === line) return i + 1
    }
  }
  const last = text.lastIndexOf('\n')
  return last < 0 ? 0 : last + 1
}

// Where a link to a part of a note leads: "#heading", by its slug or its title,
// "#^block", or "#line=N". Null when the note has no such part.
export function anchorOffset(text: string, anchor: string) {
  const name = anchor.replace(/^#/, '').trim()
  if (!name) return 0
  const line = Number(/^line=(\d+)$/.exec(name)?.[1])
  if (line >= 1) return lineOffset(text, line)
  if (/^\^[\w-]+$/.test(name)) {
    const block = new RegExp(`(?:^|[ \\t])\\${name}[ \\t]*$`, 'm').exec(text)
    return block && block.index + block[0].indexOf('^')
  }
  const items = headings(text)
  const find = (name: string) =>
    items.find(({ slug }) => slug === name) ??
    items.find(({ title }) => title.toLowerCase() === name.toLowerCase())
  // A heading can have a "#" itself, such as "C# basics". Otherwise what follows it is a
  // heading below the first one, as other apps write it, and the first one is close enough.
  const item = find(name) ?? find(name.split('#', 1)[0].trim())
  return item ? item.from : null
}
