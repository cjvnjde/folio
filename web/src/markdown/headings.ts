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
