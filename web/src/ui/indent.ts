import type { CSSProperties } from 'react'

/** How far a row or folder group of the sidebar is set in, for its level in the tree. */
export function indent(level: number): CSSProperties {
  return { '--level': level } as CSSProperties
}
