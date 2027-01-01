import { isolateHistory } from '@codemirror/commands'
import { pasteURLAsLink } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import {
  StateEffect,
  StateField,
  Transaction,
  type EditorState,
  type TransactionSpec,
} from '@codemirror/state'
import { Decoration, EditorView, type Tooltip } from '@codemirror/view'
import { createElement } from 'react'
import { atWords } from '../../markdown/quotes'
import { hiddenNow } from '../../sync/hidden'
import { matchFiles } from '../../vault/fileSearch'
import { hiddenLast } from '../../vault/hidden'
import { resolve, wikiTarget } from '../../vault/links'
import { noteLink, relative } from '../../vault/paths'
import { settle } from '../render/blockElement'
import { linkable } from './completions'
import { LinkField } from './LinkField'
import { asPreview, canPreview } from './linkOrPreview'
import { formatting, workspace, type Link, type Presentation } from '../text/presentation'
import { renderNow, unmount } from '../parts/reactWidget'
import type { Span } from '../text/textChanges'
import './linkTools.css'

type LinkTooltip = Tooltip & { texts?: (Span & { label: string })[] }
const marked = Decoration.mark({ class: 'folio-link-target' })

// A change from elsewhere moves the field along, unless it changes the texts that get the link.
function moved(value: LinkTooltip, { changes, startState, newDoc }: Transaction): LinkTooltip | null {
  const texts = value.texts?.map((text) => {
    const from = changes.mapPos(text.from, 1)
    return { ...text, from, to: Math.max(from, changes.mapPos(text.to, -1)) }
  })
  const same = texts?.every(
    ({ from, to }, i) =>
      newDoc.sliceString(from, to) === startState.sliceDoc(value.texts![i].from, value.texts![i].to),
  )
  return same ? { ...value, pos: changes.mapPos(value.pos), texts } : null
}

// Keep the same tooltip (and input DOM) as focus moves off the editor.
export const editLink = StateEffect.define<LinkTooltip | null>()
export const linkEditor = StateField.define<LinkTooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(editLink)) return effect.value
    if (value && tr.docChanged && tr.annotation(Transaction.remote)) return moved(value, tr)
    return tr.docChanged || tr.selection ? null : value
  },
  // The selection moves into the field, so the text it is for stays marked.
  provide: (field) =>
    EditorView.decorations.from(field, (value) =>
      Decoration.set(
        value?.texts?.filter(({ from, to }) => from < to).map(({ from, to }) => marked.range(from, to)) ?? [],
      ),
    ),
})

// "example.com" is a web address, not the path of a file with that name.
export function webAddress(target: string, exists: (target: string) => boolean) {
  const host = /^(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?(?=[/?#]|$)/i.exec(target)
  return host && !/\.md$/i.test(host[0]) && !exists(target) ? 'https://' + target : target
}

// Written so that it can't end the parentheses around it in Markdown.
export const linkAddress = (target: string) =>
  target.replace(/[\s<>\\()]/g, (c) => (c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c)))

type Links = Pick<Presentation, 'links' | 'open'>
const offset = { x: 0, y: 5 }

/** What to do with the link at the caret. */
export function linkActions(state: EditorState, links: Links, link: Link): LinkTooltip {
  return {
    pos: state.selection.main.head,
    create(view) {
      const dom = document.createElement('form')
      dom.className = 'folio-link-tools'
      dom.setAttribute('aria-label', 'Link actions')
      function button(text: string, click: () => void) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = text
        button.onmousedown = (event) => event.preventDefault()
        button.onclick = click
        dom.append(button)
        return button
      }
      const { target, wiki, quote } = link
      if (quote) dom.append(Object.assign(document.createElement('q'), { textContent: quote }))
      button('Open', () =>
        links.open(quote ? atWords(target, quote) : target, wiki, undefined, quote),
      ).title = target
      button('Edit link', () => view.dispatch({ effects: editLink.of(linkTools(view.state, links, [link])) }))
      if (canPreview(state, link))
        button('Show preview', () => {
          view.dispatch(asPreview(view.state, link))
          settle(view)
        })
      return { dom, offset }
    },
  }
}

// A link can't hold another one, so those that a text reaches become a part of the new one.
function labelled(state: EditorState, { from, to }: Span, links: Link[]) {
  const inside = links.filter((link) => link.from < to && from < link.to)
  from = Math.min(from, ...inside.map((link) => link.from))
  to = Math.max(to, ...inside.map((link) => link.to))
  let label = '',
    pos = from
  for (const link of inside) {
    label += state.sliceDoc(pos, link.from) + state.sliceDoc(link.start, link.end)
    pos = link.to
  }
  return { from, to, label: label + state.sliceDoc(pos, to) }
}

// The title behind an address, with the space in front of it.
function titleOf(state: EditorState, { to }: Link) {
  const title = syntaxTree(state).resolveInner(to, -1).parent?.getChild('LinkTitle')
  return title ? ' ' + state.sliceDoc(title.from, title.to) : ''
}

/** What a web address changes when it is pasted over the words of a link: only where the link leads. */
export function pasteAddress(state: EditorState, pasted: string): TransactionSpec | undefined {
  if (!/^(?:https?:\/\/|mailto:|www\.)\S+$/i.test(pasted)) return
  const { from, to } = state.selection.main
  const marks = (a: number, b: number) => /^[*_~=`]*$/.test(state.sliceDoc(a, b))
  const link = state
    .facet(formatting)
    ?.links.find(
      (link) => link.from <= from && to <= link.to && marks(link.start, from) && marks(to, link.end),
    )
  if (!link || from === to || state.sliceDoc(link.from, link.from + 1) !== '[') return
  const target = linkAddress(pasted.replace(/^www\./i, 'https://$&'))
  const words = state.sliceDoc(link.start, link.end)
  const moved = link.from + 1 - link.start
  return {
    changes: { from: link.from, to: link.to, insert: `[${words}](${target}${titleOf(state, link)})` },
    selection: { anchor: from + moved, head: to + moved },
    userEvent: 'input.format',
  }
}

/** Makes a link of the words that a web address is pasted over, or changes where theirs leads. */
export const pastedAddress = [
  EditorView.domEventHandlers({
    paste(event, view) {
      const relinked = pasteAddress(view.state, event.clipboardData?.getData('text/plain').trim() ?? '')
      if (relinked) view.dispatch(relinked)
      return !!relinked
    },
  }),
  pasteURLAsLink,
]

/** Asks where the selected texts lead, or the one that is a link already. Each gets a link of its own. */
export function linkTools(state: EditorState, links: Links, selected: Span[]): LinkTooltip {
  const { head } = state.selection.main
  const [first = { from: head, to: head }, ...others] = selected
  const link = others.length
    ? undefined
    : links.links.find((link) => link.from <= first.from && first.to <= link.to)
  const texts = [link ?? first, ...others].map((text) => labelled(state, text, links.links))
  const end = texts.at(-1)!.to
  // An address that stands in the text shows itself, so its words change with it.
  const plain = !!link && state.sliceDoc(link.from, link.from + 1) !== '['
  const title = link ? titleOf(state, link) : ''
  return {
    pos: Math.min(head, end),
    texts,
    create(view) {
      const dom = document.createElement('div')
      dom.className = 'folio-link-tools'
      const vault = () => view.state.facet(workspace)!.props()
      const address = (typed: string) =>
        webAddress(typed, (target) => {
          const { doc, entries } = vault()
          return resolve(target, false, doc.path, entries).length > 0
        })
      function finish(write?: (label: string) => string) {
        const now = view.state.field(linkEditor)?.texts ?? texts
        const changes =
          write && view.state.changes(now.map(({ from, to, label }) => ({ from, to, insert: write(label) })))
        view.dispatch({
          effects: editLink.of(null),
          changes,
          selection: changes && { anchor: changes.mapPos(now.at(-1)!.to, 1) },
          annotations: isolateHistory.of('full'),
          userEvent: 'input.format',
        })
        view.focus()
      }
      const wikiLink = (path: string) => (label: string) =>
        link!.start === link!.from + 2 ? `[[${path}]]` : `[[${path}|${label}]]`
      const field = createElement(LinkField, {
        link,
        hides: hiddenNow(vault().entries),
        find(typed) {
          // An address leads out of the vault.
          if (!link?.wiki && (/^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(typed) || address(typed) !== typed))
            return []
          const { doc, entries } = vault()
          return hiddenLast(matchFiles(linkable(entries, doc), typed), hiddenNow(entries))
        },
        onSave(typed) {
          if (typed === link?.target) return finish()
          if (link?.wiki) return finish(wikiLink(typed.replace(/[\[\]|]/g, encodeURIComponent)))
          const target = address(typed)
          if (plain && /^https?:\/\/[^\s<>]*[\w/]$/i.test(target))
            return finish(() => (link.start === link.from ? target : `<${target}>`))
          finish((label) => `[${(!plain && label) || target}](${linkAddress(target)}${title})`)
        },
        onChoose(file) {
          const { doc, entries } = vault()
          if (link?.wiki) return finish(wikiLink(wikiTarget(file, doc.path, entries)))
          const target = relative(doc.path, file.path)
          finish((label) =>
            label && !plain ? `[${label}](${target}${title})` : noteLink(doc.path, file.path),
          )
        },
        onRemove: link && link.start !== link.from ? () => finish((label) => label) : undefined,
        onClose: () => finish(),
      })
      // Right away: a phone opens its keyboard only for a focus that follows the tap.
      renderNow(dom, field)
      dom.addEventListener('focusout', () =>
        queueMicrotask(() => {
          if (dom.isConnected && !dom.contains(document.activeElement))
            view.dispatch({ effects: editLink.of(null) })
        }),
      )
      return {
        dom,
        offset,
        mount() {
          queueMicrotask(() => {
            if (!dom.isConnected) return
            const input = dom.querySelector('input')!
            input.focus({ preventScroll: true })
            input.select()
          })
        },
        destroy: () => unmount(dom),
      }
    },
  }
}
