import type { Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { readFence } from '../text/codeFence'

// A part of a note that can be collapsed: a heading with the text below it, long
// code after its first lines, or a collapsible block. A block is ordinary <details>
// HTML around Markdown, so other apps fold it too:
//
//   <details><summary>Title</summary>
//
//   Any Markdown.
//
//   </details>
export interface Section {
  details: Details | null
  // How many lines a long block of code has, or 0 for anything else.
  code: number
  // From the start of its first line to the end of its last one.
  from: number
  to: number
  // The line with the heading or title, and where the text ends that is always visible.
  line: number
  head: number
  // Collapsing hides everything from here on.
  hide: number
  // Whether it starts out open.
  open: boolean
  // Identifies it in this note without storing its text.
  key: string
}
export interface Details {
  // Where the title starts. It ends at the section's head.
  title: number
  // The text inside. The blank lines that Markdown needs next to the tags
  // aren't part of it.
  body: number
  end: number
  // The closing tag, with the blank line above it.
  tail: number
  depth: number
}
export interface Sections {
  list: Section[]
  // Where the HTML blocks that only hold tags of these sections start.
  tags: Set<number>
}

// Longer code can be collapsed to its first lines. A few more than those always show, as a
// bar in place of three lines would save no room.
const LONG = 20
const FIRST = 15

const wrap = '(?:b|strong|i|em|code|h[1-6])'
const opening = /^ {0,3}<details(\s[^<>]*)?>[ \t]*$/i
const summary = new RegExp(
  `^((?: {0,3}<details(\\s[^<>]*)?>)?[ \\t]*<summary(?:\\s[^<>]*)?>(?:<${wrap}>)*)(.*?)(?:</${wrap}>)*</summary>[ \\t]*$`,
  'i',
)
const closing = /^ {0,3}<\/details>[ \t]*$/i

interface Heading {
  kind: 'heading'
  level: number
  from: number
  end: number
}
interface Open {
  kind: 'open'
  block: number
  // The first line of the tags, and the line with the title.
  first: number
  line: number
  title: number
  head: number
  open: boolean
  close?: Close
}
interface Close {
  kind: 'close'
  block: number
  line: number
  open?: Open
}

// The tags in an HTML block that holds nothing else.
function tagsIn(doc: Text, from: number, to: number): (Open | Close)[] | null {
  const found: (Open | Close)[] = []
  const last = doc.lineAt(to).number
  for (let n = doc.lineAt(from).number; n <= last; n++) {
    const first = n
    let line = doc.line(n)
    if (closing.test(line.text)) {
      found.push({ kind: 'close', block: from, line: n })
      continue
    }
    const alone = opening.exec(line.text)
    if (alone) {
      if (n === last) return null
      line = doc.line(++n)
    }
    const match = summary.exec(line.text)
    if (!match || !!alone === /^\s*<details/i.test(line.text)) return null
    const title = line.from + match[1].length
    found.push({
      kind: 'open',
      block: from,
      first,
      line: n,
      title,
      head: title + match[3].length,
      open: /\sopen(?:\s|=|$)/i.test((alone ? alone[1] : match[2]) ?? ''),
    })
  }
  return found
}

// The long blocks of code in a block of the note, also in lists and quotes. Code without its
// end is still being written.
function longCode(doc: Text, block: SyntaxNode) {
  const found: Omit<Section, 'key'>[] = []
  block.cursor().iterate((ref) => {
    if (ref.name !== 'FencedCode') return /^(?:Blockquote|BulletList|OrderedList|ListItem)$/.test(ref.name)
    const { head, tail, drawn } = readFence(doc, ref.node)
    const code = tail ? tail.number - head.number - 1 : 0
    if (code <= LONG || drawn) return false
    const last = doc.line(head.number + FIRST)
    found.push({
      details: null,
      code,
      from: head.from,
      to: tail.from - 1,
      line: head.from,
      head: last.to,
      hide: last.to + 1,
      open: true,
    })
    return false
  })
  return found
}

function hash(text: string) {
  let value = 0x811c9dc5
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193)
  return (value >>> 0).toString(36)
}

export function readSections(tree: Tree, doc: Text): Sections {
  type Item = Heading | Open | Close | { kind: 'text'; code?: Omit<Section, 'key'>[] }
  const items: Item[] = []
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    const level = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name)?.[1]
    if (level) {
      const end = doc.lineAt(node.to).to
      const mark = node.firstChild
      // A bare "#" is still plain text in the preview.
      const bare = mark?.name === 'HeaderMark' && mark.from === node.from && mark.to === end
      items.push(bare ? { kind: 'text' } : { kind: 'heading', level: Number(level), from: node.from, end })
      continue
    }
    const text =
      node.name === 'HTMLBlock' && node.to - node.from < 4096 ? tagsIn(doc, node.from, node.to) : null
    if (text) items.push(...text)
    else items.push({ kind: 'text', code: longCode(doc, node) })
  }
  // Pair the tags. An HTML block with a tag that has no partner stays HTML, and
  // so do its partners elsewhere.
  const skip = new Set<number>()
  for (let again = true; again;) {
    again = false
    const stack: Open[] = []
    for (const item of items) {
      if ((item.kind !== 'open' && item.kind !== 'close') || skip.has(item.block)) continue
      if (item.kind === 'open') {
        item.close = undefined
        stack.push(item)
        continue
      }
      const open = stack.pop()
      item.open = open
      if (open && item.line > open.line + 1) open.close = item
      else {
        skip.add(item.block)
        again = true
      }
    }
    for (const item of items)
      if (item.kind === 'open' && !item.close && !skip.has(item.block)) {
        skip.add(item.block)
        again = true
      }
  }

  const list: Section[] = []
  const seen = new Map<string, number>()
  const key = (name: string) => {
    const count = seen.get(name) ?? 0
    seen.set(name, count + 1)
    return hash(name) + (count ? `.${count}` : '')
  }
  // A heading's section ends at the next heading of its level or above in the
  // same block, or with that block.
  type Started = { level: number; section: Section; filled: boolean }
  const blocks: Started[][] = [[]]
  const finish = (block: Started[], level: number, to: number) => {
    while (block.length && block[block.length - 1].level >= level) {
      const { section, filled } = block.pop()!
      section.to = filled ? to : section.head
    }
  }
  const tags = new Set<number>()
  for (const item of items) {
    const block = blocks[blocks.length - 1]
    const tag = (item.kind === 'open' || item.kind === 'close') && !skip.has(item.block)
    if (item.kind === 'heading') finish(block, item.level, doc.lineAt(item.from).from - 1)
    if (!tag || item.kind === 'open')
      for (const outer of blocks) for (const heading of outer) heading.filled = true
    if (item.kind === 'text')
      for (const code of item.code ?? [])
        list.push({ ...code, key: key('c' + doc.sliceString(code.from, code.head)) })
    if (item.kind === 'heading') {
      const { from, end, level } = item
      const line = doc.lineAt(from).from
      const section: Section = {
        details: null,
        code: 0,
        from: line,
        to: end,
        line,
        head: end,
        hide: end + 1,
        open: true,
        key: key(level + doc.sliceString(from, end)),
      }
      list.push(section)
      block.push({ level, section, filled: false })
    } else if (item.kind === 'open' && tag) {
      tags.add(item.block)
      const line = doc.line(item.line)
      const close = item.close!.line
      // The first line after the title is blank. It is part of the text only
      // when there is no other line.
      const only = close === item.line + 2
      const body = doc.line(item.line + (only ? 1 : 2))
      const trailing = close - 1 > body.number && !/\S/.test(doc.line(close - 1).text)
      list.push({
        details: {
          title: item.title,
          body: body.from,
          end: doc.line(close - (trailing ? 2 : 1)).to,
          tail: doc.line(trailing ? close - 1 : close).from,
          depth: blocks.length - 1,
        },
        code: 0,
        from: doc.line(item.first).from,
        to: doc.line(close).to,
        line: line.from,
        head: item.head,
        hide: line.to + 1,
        open: item.open,
        key: key('d' + doc.sliceString(item.title, item.head)),
      })
      blocks.push([])
    } else if (item.kind === 'close' && tag) {
      tags.add(item.block)
      const { tail } = list.find((s) => s.details && s.line === doc.line(item.open!.line).from)!.details!
      finish(blocks.pop()!, 0, tail - 1)
    }
  }
  finish(blocks[0], 0, doc.length)
  return { list: list.filter((s) => s.details || s.to > s.head), tags }
}
