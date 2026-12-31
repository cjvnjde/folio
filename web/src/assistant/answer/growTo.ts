// What is drawn in an answer changes its elements by itself. The ID says what it shows.
const blockOf = (node: Node) => (node instanceof HTMLElement ? node.dataset.block : undefined)

const alike = (a: Node, b: Node) =>
  a instanceof Element && b instanceof Element && a.cloneNode(false).isEqualNode(b.cloneNode(false))

function same(a: Node, b: Node): boolean {
  const block = blockOf(b)
  if (block || blockOf(a)) return block === blockOf(a)
  if (a.isEqualNode(b)) return true
  return (
    b instanceof Element &&
    !!b.querySelector('[data-block]') &&
    alike(a, b) &&
    a.childNodes.length === b.childNodes.length &&
    [...a.childNodes].every((child, i) => same(child, b.childNodes[i]))
  )
}

/**
 * Gives an element the content of another one, which is mostly the same, often with more
 * at its end. What is there already stays the same elements, so that text in them stays
 * selected, a wide table keeps its scroll position and a chart is not drawn again.
 */
export function growTo(host: Node, next: Node) {
  const before = [...host.childNodes]
  const after = [...next.childNodes]
  for (const [i, node] of after.entries()) {
    const old = before[i]
    if (!old) host.appendChild(node)
    else if (same(old, node)) continue
    else if (old instanceof Text && node instanceof Text && node.data.startsWith(old.data))
      old.appendData(node.data.slice(old.data.length))
    else if (!blockOf(old) && alike(old, node)) growTo(old, node)
    else old.replaceWith(node)
  }
  for (const old of before.slice(after.length)) old.remove()
}
