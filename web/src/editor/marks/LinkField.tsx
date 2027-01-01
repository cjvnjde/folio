import { useState } from 'react'
import type { Entry } from '../../api'
import { forInputMethod } from '../../ui/inputMethod'
import { SuggestField } from '../../ui/SuggestField'
import { BlockIcon } from '../parts/BlockIcon'
import { describeFile } from './completions'
import type { Link } from '../text/presentation'

/** Asks where a link leads: to an address, or to a file that is found while typing. */
export function LinkField({
  link,
  hides,
  find,
  onSave,
  onChoose,
  onRemove,
  onClose,
}: {
  link?: Pick<Link, 'target' | 'wiki'>
  /** Whether the owner hid a file. */
  hides: (file: Entry) => boolean
  find: (typed: string) => Entry[]
  onSave: (typed: string) => void
  onChoose: (file: Entry) => void
  onRemove?: () => void
  onClose: () => void
}) {
  const [target, setTarget] = useState(link?.target ?? '')
  return (
    <form
      className="contents"
      aria-label="Edit link"
      onSubmit={(event) => {
        event.preventDefault()
        if (target.trim()) onSave(target.trim())
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || forInputMethod(event)) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      <SuggestField
        type="text"
        aria-label="Link destination"
        placeholder={link?.wiki ? 'Note or path' : 'Note, path or URL'}
        required
        best
        value={target}
        onChange={setTarget}
        find={find}
        onChoose={onChoose}
      >
        {(file) => {
          const { name, folder, icon } = describeFile(file)
          return (
            <>
              <BlockIcon name={icon} size={17} />
              <span className={hides(file) ? 'is-hidden' : undefined}>{name}</span>
              {folder && <small>{folder}</small>}
            </>
          )
        }}
      </SuggestField>
      {/* The field keeps the focus, and with it the box stays open. */}
      <button className="folio-link-save" onMouseDown={(event) => event.preventDefault()}>
        Apply
      </button>
      {onRemove && (
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={onRemove}>
          Remove link
        </button>
      )}
    </form>
  )
}
