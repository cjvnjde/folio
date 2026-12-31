import { CornerDownLeft, EyeOff, FilePlus2, Hash, MessageCircle } from 'lucide-react'
import { pageImage } from '../icons/pageIcons'
import { snippet } from '../markdown/plain'
import { noteCount } from '../markdown/tags'
import type { Vault } from '../sync/types'
import { day } from '../vault/dates'
import { dirname } from '../vault/paths'
import { standalone } from '../vault/projects'
import { oneForm } from '../lib/text'
import type { Result } from './Finder'
import { Marked } from './Marked'
import { presentation, type Tree } from './tree'
import '../chats/chats.css'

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
  onPoint,
  onClick,
}: {
  id: string
  item: Result
  index: number
  count: number
  // Enter opens this one.
  current: boolean
  // Matches the words to mark.
  pattern?: RegExp
  tree: Tree
  vault: Vault
  // The mouse moves over it. Results that scroll under a mouse at rest don't count.
  onPoint: () => void
  onClick: () => void
}) {
  const option = {
    className: 'fn-result',
    role: 'option',
    'aria-selected': current,
    id,
    'aria-posinset': index + 1,
    'aria-setsize': count,
    onPointerMove: onPoint,
    onClick,
  }
  if ('create' in item)
    return (
      <div {...option}>
        <FilePlus2 size={17} />
        <div>
          <strong>Create “{item.create}”</strong>
          <small>No matches</small>
        </div>
        <CornerDownLeft size={15} />
      </div>
    )
  if ('notes' in item)
    return (
      <div {...option}>
        <Hash size={17} />
        <div>{item.name}</div>
        <small>{noteCount(item)}</small>
      </div>
    )
  if ('title' in item) {
    const owner = item.documentId ? tree.byId.get(item.documentId) : undefined
    const place =
      owner?.kind === 'folder'
        ? presentation(owner, false, tree.projects.get(owner.path)).title
        : owner && standalone(owner).title
    return (
      <div {...option}>
        <MessageCircle size={17} />
        <div>
          <strong className="chat-line">
            <Marked text={item.title} pattern={pattern} />
          </strong>
          <small className="chat-line">
            {place ? `Chat in ${place}` : 'Chat'} · {day(item.at)}
          </small>
          {item.excerpt && (
            <span>
              <Marked text={item.excerpt} pattern={pattern} />
            </span>
          )}
        </div>
        {current && <CornerDownLeft size={15} />}
      </div>
    )
  }
  const entry = 'kind' in item ? item : tree.byId.get(item.id)
  if (!entry) return
  const project = tree.projects.get(entry.path)
  const { icon, title, Glyph } = presentation(entry, false, project)
  const hidden = !!tree.hidden.get(entry.id)?.owner
  return (
    <div
      {...option}
      className={hidden ? `${option.className} file-hidden` : option.className}
      aria-description={hidden ? 'Hidden' : undefined}
    >
      {pageImage(tree.paths, project ?? entry, vault) || icon || <Glyph size={17} />}
      <div>
        <strong className="fn-hit-title">
          <Marked text={title} pattern={pattern} />
          {'page' in item && item.page ? <span className="fn-hit-page">p. {item.page}</span> : null}
          {'semantic' in item && item.semantic ? <span className="fn-hit-semantic">Related</span> : null}
        </strong>
        <small>{dirname(entry.path)}</small>
        {'excerpt' in item && item.excerpt && (
          <span>
            <Marked text={snippet(oneForm(item.excerpt), pattern)} pattern={pattern} />
          </span>
        )}
      </div>
      {current ? <CornerDownLeft size={15} /> : hidden && <EyeOff size={15} />}
    </div>
  )
}
