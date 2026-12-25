// Moves what the end of a page would cut to the next page: a picture as a whole, a table between
// its rows, and text between its lines. The page of the note is as long as the note, and each
// height of paper on it becomes a page of the PDF.

/** One line of text, or of what stands in it. */
export interface Line {
  top: number
  bottom: number
  /** What it starts with. */
  node: Text | Element
}

/**
 * The line that a new page starts with when the page ends in the line `cut`. `first` is the first
 * line on that page. Neither page gets a single line of a longer paragraph.
 */
export function breakAt(count: number, first: number, cut: number) {
  const at = count - cut < 2 && count > 1 ? cut - 1 : cut
  return at - first < 2 ? first : at
}

// Never cut, unless it is higher than a page.
const whole =
  'img, tr, h1, h2, h3, h4, h5, h6, summary, dt, .katex-display, .fr-diagram, .fr-chart, .view-card, .view-calendar, .pdf-name, .pdf-paper'
// These stay in one piece while they are short.
const compact = '.callout, blockquote, pre, li, footer'
const short = 220
const heading = /^h[1-6]$/
// How much text has to follow a heading on its page.
const follows = 44
// A cut this small, in pixels, can't be seen.
const slack = 1
// What moves goes a little further, so that no line of dots stays behind.
const over = 0.5
// The largest space between two elements, in pixels.
const most = 40

const isRow = ({ display, flexDirection }: CSSStyleDeclaration) =>
  display.endsWith('grid') || (display.endsWith('flex') && flexDirection.startsWith('row'))
const isShown = (node: Node | null) =>
  node instanceof Element ? node.getClientRects().length > 0 : !!node?.textContent?.trim()

/**
 * Splits a table in front of a row. The second one repeats the names of the columns, and both
 * keep the widths that the columns have.
 */
export function splitTable(table: HTMLTableElement, row: HTMLTableRowElement) {
  const widths = [...table.rows[0].cells].map((cell) => cell.getBoundingClientRect().width)
  table.style.width = `${table.getBoundingClientRect().width}px`
  table.style.minWidth = '0'
  table.style.tableLayout = 'fixed'
  const rest = table.cloneNode(false) as HTMLTableElement
  const section = row.parentElement!
  const rows = [...section.children]
  if (table.tHead) rest.append(table.tHead.cloneNode(true))
  const next = [...table.children].slice([...table.children].indexOf(section) + 1)
  const part = section.cloneNode(false) as HTMLElement
  part.append(...rows.slice(rows.indexOf(row)))
  rest.append(part, ...next)
  if (!section.childElementCount) section.remove()
  table.after(rest)
  for (const one of [table, rest])
    [...one.rows[0].cells].forEach((cell, i) => (cell.style.width = `${widths[i]}px`))
  return rest
}

export function paginate(page: HTMLElement, height: number) {
  const start = page.getBoundingClientRect().top
  const place = (element: Element) => {
    const { top, bottom } = element.getBoundingClientRect()
    return { top: top - start, bottom: bottom - start }
  }
  /** Where the page ends that has this place. */
  const endOf = (top: number) => (Math.floor((top + slack) / height) + 1) * height
  const isCut = ({ top, bottom }: { top: number; bottom: number }, room = 0) =>
    bottom + room > endOf(top) + slack && bottom - top <= height

  // Moves an element down to a place. The space around the elements before it can share some of
  // its margin, so this measures with one that is larger than any of those.
  function moveTo(element: HTMLElement, top: number) {
    element.style.marginTop = `${height}px`
    element.style.marginTop = `${height + top - place(element).top}px`
  }

  const moved = new Set<Element>()

  // Lets an element start on the next page, together with a heading in front of it.
  function push(element: HTMLElement, alone = false) {
    const end = endOf(place(element).top)
    while (!alone) {
      let before = element.previousSibling
      while (before && !isShown(before)) before = before.previousSibling
      const parent = element.parentElement!
      if (before instanceof HTMLElement && heading.test(before.localName) && endOf(place(before).top) === end)
        element = before
      else if (!before && parent !== page && !isRow(getComputedStyle(parent)) && !parent.closest('td, th'))
        element = parent
      else break
    }
    // The first thing of the note, or something that no page is high enough for.
    if (place(element).top < 1 || moved.has(element)) return false
    moved.add(element)
    moveTo(element, end + over)
    return true
  }

  // The space between two elements is of no use at the top of a page.
  function closeUp(element: HTMLElement, { top }: { top: number }) {
    const begin = endOf(top) - height
    if (top - begin < slack || top - begin > most) return
    let before = element.previousElementSibling
    while (before && !isShown(before)) before = before.previousElementSibling
    if (before && place(before).bottom <= begin + slack) moveTo(element, begin + over)
  }

  function put(element: HTMLElement, room = 0) {
    closeUp(element, place(element))
    const box = place(element)
    const wanted = heading.test(element.localName) ? follows : room
    if (box.bottom + wanted <= endOf(box.top) + slack) return
    const size = box.bottom - box.top
    if (size <= height && (element.matches(whole) || (element.matches(compact) && size <= short))) {
      push(element)
      if (isCut(place(element))) push(element, true)
    } else if (element instanceof HTMLTableElement) putTable(element)
    else if (element.childElementCount > 1 && isRow(getComputedStyle(element))) putRows(element, room)
    else putContent(element, element.matches('.callout, pre') ? 11 : room)
  }

  function putTable(table: HTMLTableElement) {
    const rows = [...table.rows]
    const end = endOf(place(table).top)
    // A cell over several rows keeps them together.
    let joined = 0
    let from = 0
    for (const [i, row] of rows.entries()) {
      if (i >= joined) from = i
      for (const cell of row.cells) joined = Math.max(joined, i + cell.rowSpan)
      if (place(row).bottom <= end + slack) continue
      const first = rows[from]
      const heads = table.tHead?.rows.length ?? 0
      if (from > heads) {
        const rest = splitTable(table, first)
        moveTo(rest, end + over)
        return put(rest)
      }
      // Nothing but the names of the columns would stay behind.
      if (place(table).top % height > slack && push(table)) return put(table)
      // This row alone is higher than a page.
      for (const cell of first.cells) putContent(cell, 0)
      if (from + 1 >= rows.length) return
      const rest = splitTable(table, rows[from + 1])
      return put(rest)
    }
  }

  // Things beside each other move together, unless they are higher than a page.
  function putRows(element: HTMLElement, room: number) {
    const rows: HTMLElement[][] = []
    for (const child of element.children as HTMLCollectionOf<HTMLElement>) {
      if (!isShown(child)) continue
      const last = rows.at(-1)
      if (last && place(child).top < place(last[0]).bottom - slack) last.push(child)
      else rows.push([child])
    }
    for (const [i, row] of rows.entries()) {
      const boxes = row.map(place)
      const top = Math.min(...boxes.map((box) => box.top))
      const bottom = Math.max(...boxes.map((box) => box.bottom))
      const end = endOf(top)
      if (bottom <= end + slack) continue
      if (bottom - top > height || (bottom - top > short * 2 && row.length > 1 && !row[0].matches(whole)))
        for (const child of row) putContent(child, room)
      else if (i) for (const child of row) moveTo(child, end + over)
      else if (push(element)) return put(element, room)
    }
  }

  const isInline = (node: Node) =>
    !(node instanceof Element) || /^(?:inline|none|contents)/.test(getComputedStyle(node).display)

  function putContent(element: HTMLElement, room: number) {
    let first: Node | null = null
    for (const node of [...element.childNodes]) {
      if (isInline(node)) {
        first ??= node
        continue
      }
      if (first) putLines(element, first, node, room)
      first = null
      put(node as HTMLElement, room)
    }
    if (first) putLines(element, first, null, room)
  }

  const range = document.createRange()

  function linesOf(first: Node, end: Node | null) {
    const lines: Line[] = []
    const add = ({ top, bottom }: { top: number; bottom: number }, node: Text | Element) => {
      if (bottom <= top) return
      const last = lines.at(-1)
      const shared = last ? Math.min(bottom, last.bottom) - Math.max(top, last.top) : 0
      if (last && shared > Math.min(bottom - top, last.bottom - last.top) / 2) {
        last.top = Math.min(last.top, top)
        last.bottom = Math.max(last.bottom, bottom)
      } else lines.push({ top, bottom, node })
    }
    function walk(node: Node) {
      if (node instanceof Text) {
        if (!node.data.trim()) return
        range.selectNodeContents(node)
        for (const { top, bottom } of range.getClientRects())
          add({ top: top - start, bottom: bottom - start }, node)
      } else if (node instanceof Element) {
        const atom = node.matches('.katex, img') || getComputedStyle(node).display.startsWith('inline-')
        if (atom) add(place(node), node)
        else node.childNodes.forEach(walk)
      }
    }
    for (let node: Node | null = first; node && node !== end; node = node.nextSibling) walk(node)
    return lines
  }

  // The first letter of a text that is in a line.
  function letterIn(text: Text, { top, bottom }: Line) {
    const middle = (top + bottom) / 2
    let [from, to] = [0, text.length]
    while (from < to) {
      const at = (from + to) >> 1
      range.setStart(text, at)
      range.setEnd(text, at + 1)
      const box = range.getBoundingClientRect()
      // A line break has no place of its own.
      if ((box.height ? box.bottom - start : -Infinity) < middle && box.bottom - start < bottom - 1)
        from = at + 1
      else to = at
    }
    return from
  }

  function putLines(element: HTMLElement, first: Node, end: Node | null, room: number) {
    let lines = linesOf(first, end)
    for (let turn = 0; turn < lines.length; turn++) {
      const cut = lines.findIndex((line) => isCut(line, room))
      if (cut < 0) return
      const bottom = endOf(lines[cut].top)
      const from = lines.findIndex((line) => endOf(line.top) === bottom)
      const at = breakAt(lines.length, from, cut)
      const starts = first === element.firstChild || !isShown(first.previousSibling)
      if (!at && starts && !element.closest('td, th')) {
        if (!push(element)) return
      } else {
        const line = lines[at]
        const gap = document.createElement('span')
        gap.className = 'pdf-gap'
        const letter = line.node instanceof Text ? letterIn(line.node, line) : 0
        const next = letter && line.node instanceof Text ? line.node.splitText(letter) : line.node
        const before = next as ChildNode
        before.before(gap)
        gap.style.height = `${bottom + over - line.top + room}px`
      }
      lines = linesOf(first, end)
    }
  }

  putContent(page, 0)
}
