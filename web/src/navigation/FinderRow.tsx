import { CornerDownLeft, Hash } from 'lucide-react'
import { pageImage } from '../icons/pageIcons'
import { snippet } from '../markdown/plain'
import { noteCount } from '../markdown/tags'
import type { Vault } from '../sync/types'
import { dirname } from '../vault/paths'
import type { Result } from './Finder'
import { presentation, type Tree } from './tree'

function highlight(excerpt: string, pattern: RegExp) {
  const parts = excerpt.split(pattern)
  return parts.map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part))
}

/** One result of the search, with the text around what was looked for. */
export function FinderRow({
  id,
  item,
  index,
  count,
  current,
  pattern,
  tree,
  vault,
  onClick,
}: {
  id: string
  item: Result
  index: number
  count: number
  // Enter opens this one.
  current: boolean
  // Matches the text to mark in an excerpt.
  pattern?: RegExp
  tree: Tree
  vault: Vault
  onClick: () => void
}) {
  const option = {
    className: 'fn-result',
    role: 'option',
    'aria-selected': current,
    id,
    'aria-posinset': index + 1,
    'aria-setsize': count,
    onClick,
  }
  if ('notes' in item)
    return (
      <div {...option}>
        <Hash size={17} />
        <div>{item.name}</div>
        <small>{noteCount(item)}</small>
      </div>
    )
  const entry = 'kind' in item ? item : tree.byId.get(item.id)
  if (!entry) return
  const { icon, title, Glyph } = presentation(entry)
  return (
    <div {...option}>
      {pageImage(tree.paths, entry, vault) || icon || <Glyph size={17} />}
      <div>
        <strong>{title}</strong>
        <small>{dirname(entry.path)}</small>
        {'excerpt' in item && item.excerpt && (
          <span>{pattern ? highlight(snippet(item.excerpt, pattern), pattern) : snippet(item.excerpt)}</span>
        )}
      </div>
      {current && <CornerDownLeft size={15} />}
    </div>
  )
}
