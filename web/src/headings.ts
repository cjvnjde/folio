import { parser } from '@lezer/markdown'

export interface Heading {
  from: number
  level: number
  title: string
  slug: string
}
export function headings(text: string): Heading[] {
  const items: Heading[] = []
  const slugs = new Set<string>()
  parser.parse(text).iterate({
    enter(node) {
      const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name)
      if (!match) return
      const title = text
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
      items.push({ from: node.from, level: Number(match[1]), title, slug })
    },
  })
  return items
}
