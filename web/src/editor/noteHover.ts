import type { EditorProps } from './types'
import { excerpt } from '../markdown/plain'
import { resolve } from '../vault/links'
import { keys } from '../ui/shortcuts'

export const openHint = `${keys('Mod-click')} to open`

export function isLocalTarget(target: string) {
  return !!target && !/^(?:#|[a-z]+:|\/\/)/i.test(target)
}

export function noteHover(host: HTMLElement, props: () => EditorProps, signal: AbortSignal) {
  let active: HTMLElement | undefined
  let timer: number | undefined
  const card = document.createElement('aside')
  card.className = 'note-hover'
  card.role = 'tooltip'
  function hide() {
    active = undefined
    clearTimeout(timer)
    card.remove()
  }
  host.addEventListener(
    'pointerover',
    (event) => {
      if (event.pointerType === 'touch' || !(event.target instanceof Element)) return
      const link = event.target.closest<HTMLElement>('[data-folio-link],[data-note-target]')
      if (!link || link === active) return
      hide()
      const { doc, entries, read } = props()
      const { folioLink, noteTarget, wiki, noteSource } = link.dataset
      const target = folioLink ?? noteTarget ?? ''
      if (!isLocalTarget(target)) return
      const matches = resolve(target, wiki === 'true', noteSource ?? doc.path, entries)
      const entry = matches.length === 1 && matches[0].kind === 'note' ? matches[0] : null
      if (!entry && !folioLink) return
      active = link
      timer = window.setTimeout(async () => {
        const content = document.createDocumentFragment()
        if (entry) {
          const heading = document.createElement('strong')
          heading.textContent = entry.path.replace(/\.md$/i, '')
          const preview = document.createElement('span')
          try {
            preview.textContent = excerpt((await read(entry.id)).text)
          } catch {
            preview.textContent = 'Preview unavailable on this device.'
          }
          content.append(heading, preview)
        }
        if (active !== link || !link.isConnected || signal.aborted) return
        if (folioLink) {
          const hint = document.createElement('small')
          hint.textContent = entry ? openHint : `${openHint} ${target}`
          content.append(hint)
        }
        card.replaceChildren(content)
        document.body.append(card)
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
      }, 280)
    },
    { signal },
  )
  host.addEventListener(
    'pointerout',
    (e) => {
      if (active && !(e.relatedTarget instanceof Node && active.contains(e.relatedTarget))) hide()
    },
    { signal },
  )
  document.addEventListener('scroll', hide, { capture: true, signal })
  document.addEventListener('keydown', hide, { signal })
  host.addEventListener('pointerdown', hide, { signal })
  window.addEventListener('blur', hide, { signal })
  signal.addEventListener('abort', hide, { once: true })
}
