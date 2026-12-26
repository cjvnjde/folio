const alike = (a: Node, b: Node) =>
  a instanceof Element && b instanceof Element && a.cloneNode(false).isEqualNode(b.cloneNode(false))

/**
 * Gives an element the content of another one, which is mostly the same, often with more
 * at its end. What is there already stays the same elements, so that text in them stays
 * selected and a wide table keeps its scroll position.
 */
export function growTo(host: Node, next: Node) {
  const before = [...host.childNodes]
  const after = [...next.childNodes]
  let same = 0
  while (same < after.length && before[same]?.isEqualNode(after[same])) same++
  const last = before[same]
  const longer = after[same]
  if (last && longer) {
    if (last instanceof Text && longer instanceof Text && longer.data.startsWith(last.data)) {
      last.appendData(longer.data.slice(last.data.length))
      same++
    } else if (alike(last, longer)) {
      growTo(last, longer)
      same++
    }
  }
  for (const old of before.slice(same)) old.remove()
  for (const added of after.slice(same)) host.appendChild(added)
}
