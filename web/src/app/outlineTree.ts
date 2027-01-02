import type { Heading } from '../markdown/headings'

export interface OutlineNode {
  heading: Heading
  /** Stable identifier within the note (headingSlugs guarantees uniqueness). */
  key: string
  /** 1-based visual nesting depth, normalized so shallowest sections sit flush left. */
  depth: number
  children: OutlineNode[]
}

/**
 * Turns a flat list of Markdown headings into a nested tree. Notes that start at H2
 * stay flush left, and skipped levels (such as H1 directly to H3) nest cleanly under
 * their parent without phantom guide rails.
 */
export function buildOutline(sections: readonly Heading[]): OutlineNode[] {
  const roots: OutlineNode[] = []
  const stack: OutlineNode[] = []
  for (const heading of sections) {
    while (stack.length && stack[stack.length - 1].heading.level >= heading.level) stack.pop()
    const node: OutlineNode = {
      heading,
      key: heading.slug || `h-${heading.from}`,
      depth: stack.length + 1,
      children: [],
    }
    const parent = stack[stack.length - 1]
    if (parent) parent.children.push(node)
    else roots.push(node)
    stack.push(node)
  }
  return roots
}

/**
 * Resolves which outline node should show as active and which parent branch rail
 * should highlight. When the active heading sits inside a collapsed ancestor, the
 * outermost collapsed ancestor stands in for it until expanded.
 */
export function activeOutline(
  roots: readonly OutlineNode[],
  activeFrom: number | undefined,
  collapsed: ReadonlySet<string>,
): { current?: string; branch?: string } {
  if (activeFrom === undefined) return {}
  function trace(
    nodes: readonly OutlineNode[],
    parent?: string,
  ): { current?: string; branch?: string } | null {
    for (const node of nodes) {
      if (node.heading.from === activeFrom) return { current: node.key, branch: parent }
      const inside = trace(node.children, node.key)
      if (!inside) continue
      if (collapsed.has(node.key)) return { current: node.key, branch: parent }
      return inside
    }
    return null
  }
  return trace(roots) ?? {}
}
