import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, type Tooltip } from '@codemirror/view'
import type { Span } from './gallery'
import type { Link, Presentation } from './presentation'

type LinkTooltip = Tooltip & { marked?: Span[] }
const marked = Decoration.mark({ class: 'folio-link-target' })

// Keep the same tooltip (and input DOM) as focus moves off the editor.
export const editLink = StateEffect.define<LinkTooltip | null>()
export const linkEditor = StateField.define<LinkTooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(editLink)) return effect.value
    return tr.docChanged || tr.selection ? null : value
  },
  // The selection moves into the field, so the text it is for stays marked.
  provide: (field) =>
    EditorView.decorations.from(field, (value) =>
      Decoration.set(value?.marked?.map(({ from, to }) => marked.range(from, to)) ?? []),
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

type Links = Pick<Presentation, 'links' | 'open' | 'exists'>
const offset = { x: 0, y: 5 }

function tools(label: string) {
  const dom = document.createElement('form')
  dom.className = 'folio-link-tools'
  dom.setAttribute('aria-label', label)
  function button(text: string, click: () => void) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = text
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = click
    dom.append(button)
    return button
  }
  return { dom, button }
}

/** What to do with the link at the caret. */
export function linkActions(state: EditorState, links: Links, link: Link): LinkTooltip {
  return {
    pos: state.selection.main.head,
    create(view) {
      const { dom, button } = tools('Link actions')
      button('Open', () => links.open(link.target, link.wiki)).title = link.target
      button('Edit link', () => view.dispatch({ effects: editLink.of(linkTools(view.state, links, [link])) }))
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

/** Asks where the selected texts lead, or the one that is a link already. Each gets a link of its own. */
export function linkTools(state: EditorState, links: Links, selected: Span[]): LinkTooltip {
  const { head } = state.selection.main
  const [first = { from: head, to: head }, ...others] = selected
  const link = others.length
    ? undefined
    : links.links.find((link) => link.from <= first.from && first.to <= link.to)
  const texts = [link ?? first, ...others].map((text) => labelled(state, text, links.links))
  const end = texts.at(-1)!.to
  return {
    pos: Math.min(head, end),
    marked: texts.filter(({ from, to }) => from < to),
    create(view) {
      const { dom, button } = tools('Edit link')
      const input = document.createElement('input')
      input.type = 'text'
      input.placeholder = link?.wiki ? 'Note or path' : 'URL or path'
      input.setAttribute('aria-label', 'Link destination')
      input.value = link?.target ?? ''
      input.required = true
      input.autocomplete = 'off'
      input.spellcheck = false
      dom.append(input)
      function finish(write?: (label: string) => string) {
        const changes =
          write &&
          view.state.changes(texts.map(({ from, to, label }) => ({ from, to, insert: write(label) })))
        view.dispatch({
          effects: editLink.of(null),
          changes,
          selection: changes && { anchor: changes.mapPos(end, 1) },
          annotations: isolateHistory.of('full'),
          userEvent: 'input.format',
        })
        view.focus()
      }
      const save = button('Apply', () => dom.requestSubmit())
      save.className = 'folio-link-save'
      if (link && link.start !== link.from) button('Remove link', () => finish((label) => label))
      dom.onsubmit = (event) => {
        event.preventDefault()
        const typed = input.value.trim()
        if (!typed) return
        if (typed === link?.target) return finish()
        const target = link?.wiki ? typed : webAddress(typed, links.exists)
        if (link?.wiki) {
          const path = target.replace(/[\[\]|]/g, encodeURIComponent)
          finish((label) => (link.start === link.from + 2 ? `[[${path}]]` : `[[${path}|${label}]]`))
        } else finish((label) => `[${label || target}](${linkAddress(target)})`)
      }
      dom.onkeydown = (event) => {
        if (event.key === 'Escape' && !event.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          finish()
        }
      }
      dom.onfocusout = () =>
        queueMicrotask(() => {
          if (dom.isConnected && !dom.contains(document.activeElement))
            view.dispatch({ effects: editLink.of(null) })
        })
      return {
        dom,
        offset,
        mount() {
          queueMicrotask(() => {
            if (!dom.isConnected) return
            input.focus({ preventScroll: true })
            input.select()
          })
        },
      }
    },
  }
}
