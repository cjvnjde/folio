import { parser } from '@lezer/markdown'
import { bodyStart } from './properties'

export interface Heading {
  from: number
  level: number
  title: string
  slug: string
}
export function headings(text: string): Heading[] {
  const items: Heading[] = []
  const slugs = new Set<string>()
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
      const stem = title
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
        .replace(/\s+/g, '-')
      let slug = stem
      for (let i = 1; slugs.has(slug); i++) slug = `${stem}-${i}`
      slugs.add(slug)
      items.push({ from: start + node.from, level: Number(match[1]), title, slug })
    },
  })
  return items
}
