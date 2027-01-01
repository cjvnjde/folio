import type { EditorProps } from '../types'
import { excerpt, plainText } from '../../markdown/plain'
import { placeOf } from '../../markdown/quotes'
import { resolve } from '../../vault/links'
import { withoutEnding } from '../../vault/paths'
import { whileResting } from '../../ui/rest'
import { keys } from '../../ui/shortcuts'
import { sourceIcon } from '../parts/sourceIcon'

export const openHint = `${keys('Mod-click')} to open`

export function isLocalTarget(target: string) {
  return !!target && !/^(?:#|[a-z]+:|\/\/)/i.test(target)
}

const links = '[data-folio-link],[data-note-target],[data-quote]'
const footnotes = '[data-footnote]'
/** What this shows a card for. */
export const hasPreview = `${links},${footnotes}`

/** Shows what is in a linked note, or in a footnote, while the mouse rests on it. */
export function noteHover(
  host: HTMLElement,
  props: () => EditorProps,
  signal: AbortSignal,
  footnote: (label: string) => string,
) {
  const card = document.createElement('aside')
  card.className = 'note-hover'
  card.role = 'tooltip'
  whileResting(host, (at, shown) => void show(at.target, shown), signal)

  async function show(target: Element, shown: AbortSignal) {
    const number = target.closest<HTMLElement>(footnotes)
    const said = number && plainText(footnote(number.dataset.footnote!))
    if (said) {
      const text = document.createElement('span')
      text.textContent = said
      return open(number, text, shown)
    }
    const link = target.closest<HTMLElement>(links)
    if (!link) return
    if (link.dataset.quote) return cite(link, link.dataset.quote, shown)
    const { doc, entries, read } = props()
    const { folioLink, noteTarget, wiki, noteSource } = link.dataset
    const address = folioLink ?? noteTarget ?? ''
    if (!isLocalTarget(address)) return
    const matches = resolve(address, wiki === 'true', noteSource ?? doc.path, entries)
    const entry = matches.length === 1 && matches[0].kind === 'note' ? matches[0] : null
    if (!entry && !folioLink) return
    const content = document.createDocumentFragment()
    if (entry) {
      const heading = document.createElement('strong')
      heading.textContent = withoutEnding(entry.path)
      const preview = document.createElement('span')
      try {
        preview.textContent = excerpt((await read(entry.id)).text)
      } catch {
        preview.textContent = 'Preview unavailable on this device.'
      }
      content.append(heading, preview)
    }
    if (shown.aborted || !link.isConnected) return
    if (folioLink) {
      const hint = document.createElement('small')
      hint.textContent = entry ? openHint : `${openHint} ${address}`
      content.append(hint)
    }
    open(link, content, shown)
  }

  // The words of a page or note that the text relies on.
  function cite(link: HTMLElement, quote: string, shown: AbortSignal) {
    // They are above the actions of the link with the caret already.
    if (host.closest('.cm-editor')?.querySelector('.folio-link-tools q')?.textContent === quote) return
    const { doc, entries } = props()
    const { folioLink, noteTarget, wiki, noteSource } = link.dataset
    const address = folioLink ?? noteTarget ?? link.getAttribute('href')!
    const [entry] = isLocalTarget(address)
      ? resolve(address, wiki === 'true', noteSource ?? doc.path, entries)
      : []
    const from = document.createElement('small')
    const place = /#(?:page|line)=\d+$/.exec(address)?.[0] ?? ''
    from.append(sourceIcon(address), placeOf(entry ? entry.path + place : address))
    const words = document.createElement('q')
    words.textContent = quote
    const content = document.createDocumentFragment()
    content.append(from, words)
    if (folioLink) {
      const hint = document.createElement('small')
      hint.textContent = openHint
      content.append(hint)
    }
    open(link, content, shown)
  }

  function open(from: HTMLElement, content: Node, shown: AbortSignal) {
    card.replaceChildren(content)
    card.classList.toggle('is-footnote', 'footnote' in from.dataset)
    card.classList.toggle('source-card', 'quote' in from.dataset)
    document.body.append(card)
    shown.addEventListener('abort', () => card.remove(), { once: true })
    place(from)
  }

  function place(link: HTMLElement) {
    const box = link.getBoundingClientRect()
    const left = Math.max(8, Math.min(box.left, innerWidth - card.offsetWidth - 8))
    // The actions of the link with the caret keep their place.
    const tools = host.closest('.cm-editor')?.querySelector('.folio-link-tools')?.getBoundingClientRect()
    const below = box.bottom + 7,
      above = box.top - card.offsetHeight - 7
    const top = [below, above].find((top) => {
      const bottom = top + card.offsetHeight
      if (top < 8 || bottom > innerHeight - 9) return false
      return (
        !tools ||
        bottom <= tools.top ||
        top >= tools.bottom ||
        left + card.offsetWidth <= tools.left ||
        left >= tools.right
      )
    })
    if (top === undefined && tools) return card.remove()
    card.style.left = left + 'px'
    card.style.top = (top ?? Math.max(8, above)) + 'px'
  }
}
