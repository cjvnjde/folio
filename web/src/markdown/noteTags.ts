import type { SyntaxNode } from '@lezer/common'
import { parseDocument } from 'yaml'
import { markdownSupport } from './grammar'
import { linkUrl } from './nodes'
import { bodyStart, properties } from './properties'
import { anyTag, validTag } from './tags'
import { folded } from '../lib/text'

// The whole label of a link opens the link. Brackets alone are not a link.
export function inLink(node: SyntaxNode) {
  for (let up = node.parent; up; up = up.parent)
    if ((up.name === 'Link' || up.name === 'Image') && (linkUrl(up) || up.getChild('LinkLabel'))) return true
  return false
}

// A property is a list, or text with commas or spaces between the names.
function propertyTags(text: string) {
  const { start, end, existing } = properties(text)
  const header = text.slice(start, end)
  if (!existing || !/^tags[ \t]*:/m.test(header)) return []
  let value: unknown
  try {
    value = parseDocument(header, { logLevel: 'silent' }).toJS()?.tags
  } catch {
    return []
  }
  const names = typeof value === 'string' ? value.split(/[\s,]+/) : Array.isArray(value) ? value : []
  return names.flatMap((name) => {
    if (typeof name !== 'string') return []
    const tag = name.trim().replace(/^#/, '')
    return validTag(tag) ? [tag] : []
  })
}

export interface TagUse {
  name: string
  from: number
}

// Every tag of a note once. One from the properties points at the first line of text.
export function noteTags(text: string): TagUse[] {
  const found = new Map<string, TagUse>()
  const add = (name: string, from: number) => {
    const key = folded(name)
    if (!found.has(key)) found.set(key, { name, from })
  }
  const listed = propertyTags(text)
  if (listed.length) {
    const body = bodyStart(text)
    const from = body + /^(?:[^\S\r\n]*(?:\r\n?|\n))*/.exec(text.slice(body))![0].length
    for (const name of listed) add(name, from)
  }
  if (anyTag.test(text))
    markdownSupport.language.parser.parse(text).iterate({
      enter({ name, from, to, node }) {
        if (name === 'Tag' && !inLink(node)) add(text.slice(from + 1, to), from)
      },
    })
  return [...found.values()]
}
