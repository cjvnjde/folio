import type { Text } from '@codemirror/state'
import type { Tree } from '@lezer/common'

export type Alignment = 'left' | 'center' | 'right'

/**
 * A portable HTML alignment block around Markdown:
 *
 *   <div align="center">
 *
 *   Any Markdown.
 *
 *   </div>
 *
 * Live Preview hides the wrapper tags (and their blank separator lines) and
 * aligns the lines and blocks inside, while keeping standard Markdown that
 * GitHub, Obsidian and PDF export render the same way.
 */
export interface AlignedBlock {
  align: Alignment
  /** Full wrapper span, from the start of the opening tag line to the end of the closing tag line. */
  from: number
  to: number
  /** First offset of the visible body inside the wrapper. */
  body: number
  /** Last offset of the visible body inside the wrapper. */
  end: number
  /** Start of the closing tag region (including an optional blank line right before </div>). */
  tail: number
  /** Nesting depth (0 for outermost). */
  depth: number
}

export interface AlignedBlocks {
  list: AlignedBlock[]
  /** Starting offsets of HTMLBlock nodes that hold only alignment wrapper tags. */
  tags: Set<number>
}

const openingDiv =
  /^ {0,3}<div\s+align=(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))\s*>[ \t]*$/i
const closingDiv = /^ {0,3}<\/div>[ \t]*$/i
const anyDivTag = /<(\/?)div(?:\s[^<>]*)?(\/?)>/gi

interface OpenTag {
  kind: 'open'
  align: Alignment
  block: number
  line: number
  close?: CloseTag
}
interface CloseTag {
  kind: 'close'
  block: number
  line: number
  open?: OpenTag
}
type PlainDiv = { kind: 'plainOpen' } | { kind: 'plainClose' }
type Item = OpenTag | CloseTag | PlainDiv

// Recognizes HTML blocks whose non-empty lines are solely <div align="..."> and/or </div> tags.
function tagsIn(doc: Text, from: number, to: number): (OpenTag | CloseTag)[] | null {
  const found: (OpenTag | CloseTag)[] = []
  const first = doc.lineAt(from).number
  const last = doc.lineAt(to).number
  for (let n = first; n <= last; n++) {
    const { text } = doc.line(n)
    if (!text.trim()) continue
    const open = openingDiv.exec(text)
    if (open) {
      found.push({
        kind: 'open',
        align: (open[1] ?? open[2] ?? open[3]).toLowerCase() as Alignment,
        block: from,
        line: n,
      })
      continue
    }
    if (closingDiv.test(text)) {
      found.push({ kind: 'close', block: from, line: n })
      continue
    }
    return null
  }
  return found.length ? found : null
}

// Tracks plain <div> / </div> tags inside arbitrary HTML blocks so their </div>
// never falsely closes an outer alignment wrapper.
function plainDivs(text: string): PlainDiv[] {
  const found: PlainDiv[] = []
  for (const match of text.matchAll(anyDivTag)) {
    if (match[2]) continue
    found.push({ kind: match[1] ? 'plainClose' : 'plainOpen' })
  }
  return found
}

/** Finds all balanced <div align="..."> ... </div> wrapper blocks in the document. */
export function readAlignedBlocks(tree: Tree, doc: Text): AlignedBlocks {
  const items: Item[] = []
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== 'HTMLBlock') continue
    const pure = node.to - node.from < 4096 ? tagsIn(doc, node.from, node.to) : null
    if (pure) items.push(...pure)
    else items.push(...plainDivs(doc.sliceString(node.from, node.to)))
  }

  // Pair alignment tags. Any HTML block containing an unmatched tag stays literal HTML.
  const skip = new Set<number>()
  for (let again = true; again;) {
    again = false
    const stack: (OpenTag | 'plain')[] = []
    for (const item of items) {
      if (item.kind === 'plainOpen') {
        stack.push('plain')
        continue
      }
      if (item.kind === 'plainClose') {
        if (stack.at(-1) === 'plain') stack.pop()
        continue
      }
      if (skip.has(item.block)) continue
      if (item.kind === 'open') {
        item.close = undefined
        stack.push(item)
        continue
      }
      if (stack.at(-1) === 'plain') {
        stack.pop()
        skip.add(item.block)
        again = true
        continue
      }
      const open = stack.pop()
      item.open = open && open !== 'plain' ? open : undefined
      if (item.open && item.line > item.open.line + 1) item.open.close = item
      else {
        skip.add(item.block)
        again = true
      }
    }
    for (const item of items) {
      if (item.kind === 'open' && !item.close && !skip.has(item.block)) {
        skip.add(item.block)
        again = true
      }
    }
  }

  const list: AlignedBlock[] = []
  const tags = new Set<number>()
  let depth = 0
  for (const item of items) {
    if ((item.kind !== 'open' && item.kind !== 'close') || skip.has(item.block)) continue
    tags.add(item.block)
    if (item.kind === 'open') {
      const openLine = item.line
      const closeLine = item.close!.line
      const only = closeLine === openLine + 2
      const leading = !only && !/\S/.test(doc.line(openLine + 1).text)
      const bodyLine = doc.line(openLine + (leading ? 2 : 1))
      const trailing = closeLine - 1 > bodyLine.number && !/\S/.test(doc.line(closeLine - 1).text)
      const endLine = doc.line(closeLine - (trailing ? 2 : 1))
      const tailLine = doc.line(trailing ? closeLine - 1 : closeLine)
      list.push({
        align: item.align,
        from: doc.line(openLine).from,
        to: doc.line(closeLine).to,
        body: bodyLine.from,
        end: endLine.to,
        tail: tailLine.from,
        depth,
      })
      depth++
    } else {
      depth = Math.max(0, depth - 1)
    }
  }
  return { list, tags }
}

/** Whether a line is a standalone alignment wrapper tag. */
export const isAlignTagLine = (text: string) => openingDiv.test(text) || closingDiv.test(text)
