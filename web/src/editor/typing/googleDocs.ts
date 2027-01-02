// Google Docs says with styles what other pages say with tags: a bold word is a <span>
// with a weight, a checklist has a picture of each box, and an empty line is a <br>
// between two blocks. This makes ordinary HTML of it, which clipboard.ts can read.
//
// It is only for what comes from there. A browser writes styles into what it copies from
// any page, and those say how the page looks: a dark page is not one long highlight.

// Where marks cover the same words, the first of them goes around the others.
const order = ['a', 'strong', 'em', 'del', 'u', 'mark', 'sup', 'sub', 'code'] as const
type Mark = (typeof order)[number]

/** Some text, a line break or a picture, with what marks it. A link has its address. */
interface Piece {
  node: ChildNode
  marks: Map<Mark, string>
}

const monospace = /monospace|\bmono\b|\bcode\b|consolas|courier|menlo|monaco/i

const isText = (node: Node) => node.nodeType === Node.TEXT_NODE
const isBreak = (node: Node) => node.nodeName === 'BR'
const isPicture = (node: Node) => node.nodeName === 'IMG'
const isInline = (node: Node) => isText(node) || /^(?:A|BR|IMG|SPAN)$/.test(node.nodeName)
const isEmpty = ({ node }: Piece) => !isPicture(node) && !node.textContent?.trim()

/** Whether a background is a highlight. White and gray come along with text from other pages. */
function isColor(background: string) {
  const [red, green, blue, alpha = 1] = (background.match(/[\d.]+/g) ?? []).map(Number)
  return alpha > 0 && Math.max(red, green, blue) - Math.min(red, green, blue) > 15
}

function marksOf(node: Node, block: Element) {
  const around: HTMLElement[] = []
  for (let el = node.parentElement; el && el !== block; el = el.parentElement) around.push(el)
  const style = (name: 'fontWeight' | 'fontStyle' | 'fontFamily' | 'verticalAlign' | 'backgroundColor') =>
    around.map((el) => el.style[name]).find(Boolean) ?? ''
  const lines = around.map((el) => el.style.textDecoration).join()
  const link = around.find((el) => el.tagName === 'A')?.getAttribute('href')
  const marks = new Map<Mark, string>()
  if (link) marks.set('a', link)
  if (/^bold|^[6-9]\d\d/.test(style('fontWeight'))) marks.set('strong', '')
  if (style('fontStyle') === 'italic') marks.set('em', '')
  if (lines.includes('line-through')) marks.set('del', '')
  // Every link is underlined there.
  if (lines.includes('underline') && !link) marks.set('u', '')
  if (style('verticalAlign') === 'super') marks.set('sup', '')
  if (style('verticalAlign') === 'sub') marks.set('sub', '')
  if (monospace.test(style('fontFamily'))) marks.set('code', '')
  else if (isColor(style('backgroundColor'))) marks.set('mark', '')
  return marks
}

function piecesOf(nodes: Iterable<ChildNode>, block: Element): Piece[] {
  return [...nodes].flatMap((node) =>
    isText(node) || isBreak(node) || isPicture(node)
      ? [{ node, marks: marksOf(node, block) }]
      : piecesOf(node.childNodes, block),
  )
}

/** How many of these pieces the mark of the first one covers. */
function reach(pieces: Piece[], mark: Mark) {
  const { marks } = pieces[0]
  const same = (name: Mark) => (piece: Piece) => piece.marks.get(name) === marks.get(name)
  const covered = (piece: Piece) =>
    same(mark)(piece) && (mark !== 'code' || (isText(piece.node) && same('a')(piece)))
  let end = pieces.findIndex((piece) => !covered(piece))
  if (end < 0) end = pieces.length
  // Markdown can't mark a space or a line break at either end.
  while (end && isEmpty(pieces[end - 1])) end--
  return end
}

/** Puts pieces into tags, the longest one outside, so that none has to end in the middle of another. */
function tagged(pieces: Piece[], inside: Mark[] = []) {
  const nodes: Node[] = []
  for (let at = 0; at < pieces.length;) {
    const { node, marks } = pieces[at]
    const rest = pieces.slice(at)
    const [longest] = order
      .filter((mark) => marks.has(mark) && !inside.includes(mark) && !isEmpty(rest[0]))
      .map((mark) => ({ mark, length: reach(rest, mark) }))
      .sort((a, b) => b.length - a.length)
    if (!longest?.length) {
      nodes.push(node)
      at++
      continue
    }
    const { mark, length } = longest
    const tag = node.ownerDocument!.createElement(mark)
    if (mark === 'a') tag.setAttribute('href', marks.get(mark)!)
    const marked = rest.slice(0, length)
    // Code is taken as written, with nothing else in it.
    tag.append(...(mark === 'code' ? marked.map((piece) => piece.node) : tagged(marked, [...inside, mark])))
    nodes.push(tag)
    at += length
  }
  return nodes
}

/** The parts of a text with empty lines between them, without the breaks around them. */
function paragraphs(pieces: Piece[]) {
  const parts: Piece[][] = []
  let part: Piece[] = [],
    breaks: Piece[] = []
  for (const piece of pieces) {
    if (isEmpty(piece) && (isBreak(piece.node) || !part.length || breaks.length)) {
      if (isBreak(piece.node)) breaks.push(piece)
      continue
    }
    if (!part.length || breaks.length > 1) parts.push((part = []))
    else part.push(...breaks)
    breaks = []
    part.push(piece)
  }
  return parts
}

const inOneCell = (table: HTMLTableElement) => table.querySelectorAll('td,th').length === 1

/** What Folio shows without a mark, or what is only the look of such a text there. */
function lookOf(block: Element): Mark[] {
  if (/^H\d$/.test(block.tagName)) return ['strong', 'em', 'u']
  if (block.closest('li')?.getAttribute('aria-checked') === 'true') return ['del']
  const table = block.closest('table')
  return table && !inOneCell(table) && table.rows[0].contains(block) ? ['strong'] : []
}

/** Writes the text that is right in a block with tags. */
function writeText(block: Element) {
  const runs: ChildNode[][] = []
  let run: ChildNode[] | undefined
  for (const node of block.childNodes) {
    if (!isInline(node)) run = undefined
    else if (run) run.push(node)
    else runs.push((run = [node]))
  }
  const look = lookOf(block)
  for (const nodes of runs) {
    const next = nodes.at(-1)!.nextSibling
    const pieces = piecesOf(nodes, block)
    for (const node of nodes) node.remove()
    const words = pieces.filter((piece) => !isEmpty(piece))
    const same = look.filter((mark) => words.every(({ marks }) => marks.has(mark)))
    for (const { node, marks } of pieces) {
      for (const mark of same) marks.delete(mark)
      // Several spaces are kept apart by some that don't break.
      if (isText(node)) node.textContent = node.textContent!.replace(/[ \u00a0]{2,}/g, ' ')
    }
    const parts = paragraphs(pieces).map((part) => tagged(part))
    for (const part of parts) {
      const line = block.ownerDocument.createElement('p')
      line.append(...part)
      block.insertBefore(line, next)
      if (parts.length === 1) line.replaceWith(...line.childNodes)
    }
  }
  // Text that starts anew in the middle of a line would get a backslash there.
  block.normalize()
}

/** The lines of a paragraph that is nothing but code. */
function codeOf(block: Element) {
  const pieces = piecesOf(block.childNodes, block)
  const words = pieces.filter((piece) => !isEmpty(piece))
  const isCode = ({ node, marks }: Piece) => isText(node) && marks.has('code') && !marks.has('a')
  if (!words.length || !words.every(isCode)) return
  return pieces.map(({ node }) => (isBreak(node) ? '\n' : node.textContent)).join('')
}

/** Makes one block of the paragraphs of code that follow each other. */
function writeCode(host: Element) {
  let code: Element | undefined,
    lines = 0
  for (const block of [...host.children]) {
    lines++
    if (isBreak(block)) continue
    const text = block.tagName === 'P' && codeOf(block)
    if (!text) code = undefined
    else if (code) {
      code.append('\n'.repeat(lines) + text.replaceAll('\u00a0', ' '))
      block.remove()
    } else {
      code = block.ownerDocument.createElement('code')
      code.append(text.replaceAll('\u00a0', ' '))
      const frame = block.ownerDocument.createElement('pre')
      frame.append(code)
      block.replaceWith(frame)
    }
    lines = 0
  }
}

function writeItem(item: Element) {
  if (item.getAttribute('role') === 'checkbox') {
    item.querySelector(':scope > img')?.remove()
    const box = item.ownerDocument.createElement('input')
    box.setAttribute('type', 'checkbox')
    if (item.getAttribute('aria-checked') === 'true') box.setAttribute('checked', '')
    item.prepend(box)
  }
  // With a paragraph in each item, there would be an empty line after it.
  const lines = item.querySelectorAll(':scope > p')
  if (lines.length === 1) lines[0].replaceWith(...lines[0].childNodes)
}

export function readGoogleDocs(root: ParentNode) {
  const page = root.querySelector('[id^="docs-internal-guid-"]')
  if (!page) return
  page.querySelectorAll('li').forEach(writeItem)
  writeCode(page)
  for (const cell of page.querySelectorAll('td,th')) {
    const align = cell.querySelector('p')?.style.textAlign
    if (align) cell.setAttribute('align', align)
    // A table of one cell is a frame around some text, which is often code.
    if (inOneCell(cell.closest('table')!)) writeCode(cell)
  }
  for (const block of [page, ...page.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,td,th')]) {
    if (block instanceof HTMLElement && /^(?:P|H[1-6])$/.test(block.tagName) && !block.closest('td,th,li')) {
      const align = block.style.textAlign.trim().toLowerCase()
      if (align === 'center' || align === 'right') block.setAttribute('align', align)
    }
    writeText(block)
  }
}
