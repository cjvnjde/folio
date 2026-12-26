import { parser } from '@lezer/markdown'
import { bodyStart } from './properties'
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
  // The line that closes a YAML header would turn its last field into a heading.
  const start = bodyStart(text)
  const body = text.slice(start)
  parser.parse(body).iterate({
    enter(node) {
      const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name)
      if (!match) return
      const title = body
        .slice(node.from, node.to)
        .replace(/^#{1,6}[ \t]+/, '')
        .replace(/[ \t]+#+[ \t]*$/, '')
        .replace(/\r?\n[=-]+\s*$/, '')
        .trim()
      items.push({ from: start + node.from, level: Number(match[1]), title, slug: slug(title) })
    },
  })
  return items
}

// Where a link to a part of a note leads: "#heading", by its slug or its title, or
// "#^block". Null when the note has no such part.
export function anchorOffset(text: string, anchor: string) {
  const name = anchor.replace(/^#/, '').trim()
  if (!name) return 0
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
