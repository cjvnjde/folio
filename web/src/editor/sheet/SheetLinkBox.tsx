import { Popover } from '@base-ui/react/popover'
import type { Entry } from '../../api'
import { hiddenNow } from '../../sync/hidden'
import { PopoverPopup } from '../../ui/PopoverPopup'
import { matchFiles } from '../../vault/fileSearch'
import { hiddenLast } from '../../vault/hidden'
import { resolve, wikiTarget } from '../../vault/links'
import { label } from '../../vault/titles'
import { linkable } from '../marks/completions'
import { webAddress } from '../marks/linkEditor'
import { LinkField } from '../marks/LinkField'
import { linkedFile } from './places'

/** Asks where the link of a cell leads: to a note, a file, an address or a place in the sheet. */
export function SheetLinkBox({
  entry,
  entries,
  link,
  tab,
  anchor,
  save,
  close,
}: {
  entry: Entry
  entries: Entry[]
  /** Where it leads now. */
  link?: string
  /** The open tab, for a place without one. */
  tab: string
  anchor: () => Element | null
  save: (target: string | undefined, label?: string) => void
  close: () => void
}) {
  const { path } = entry
  function target(typed: string) {
    if (typed.startsWith('#')) return typed.includes('!') ? typed : `#${tab}!${typed.slice(1)}`
    if (/^[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/i.test(typed)) return `mailto:${typed}`
    const found = webAddress(typed, (target) => resolve(target, true, path, entries).length > 0)
    return /^[a-z][a-z\d+.-]*:/i.test(found) ? found : wikiLink(found)
  }
  return (
    <Popover.Root open onOpenChange={(open) => open || close()}>
      <PopoverPopup className="folio-link-tools is-popup" label="Link" anchor={anchor} finalFocus={false}>
        <LinkField
          link={link ? { target: linkedFile(link) ?? link, wiki: false } : undefined}
          hides={hiddenNow(entries)}
          find={(typed) =>
            /^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(typed)
              ? []
              : hiddenLast(matchFiles(linkable(entries, entry), typed), hiddenNow(entries))
          }
          onSave={(typed) => save(target(typed))}
          onChoose={(file) => save(wikiLink(wikiTarget(file, path, entries)), label(file))}
          onRemove={link ? () => save(undefined) : undefined}
          onClose={close}
        />
      </PopoverPopup>
    </Popover.Root>
  )
}

/** A link to a file as a cell has it. Its brackets can't be in the path. */
export const wikiLink = (path: string) => `[[${path.replace(/[[\]|]/g, encodeURIComponent)}]]`
