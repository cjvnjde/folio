/** How far a row of the sidebar is set in, for its level in the tree. */
export function indent(level: number) {
  return { paddingInlineStart: `min(${7 + 20 * (level - 1)}px, 48%)` }
}
