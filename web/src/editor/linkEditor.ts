import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, type Tooltip } from '@codemirror/view'
import type { Link, Presentation } from './presentation'

type LinkTooltip = Tooltip & { marked?: { from: number; to: number } }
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
      value?.marked ? Decoration.set(marked.range(value.marked.from, value.marked.to)) : Decoration.none,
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

export function linkTools(
  state: EditorState,
  link: Link | undefined,
  editing: boolean,
  { open, exists }: Pick<Presentation, 'open' | 'exists'>,
  range: { from: number; to: number } = state.selection.main,
): LinkTooltip {
  const from = link?.from ?? range.from,
    to = link?.to ?? range.to
  return {
    pos: state.selection.main.head,
    marked: editing && from < to ? { from, to } : undefined,
    create(view) {
      const dom = document.createElement('form')
      dom.className = 'folio-link-tools'
      dom.setAttribute('aria-label', editing ? 'Edit link' : 'Link actions')
      function button(text: string, click: () => void) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = text
        button.onmousedown = (event) => event.preventDefault()
        button.onclick = click
        dom.append(button)
        return button
      }
      const offset = { x: 0, y: 5 }
      if (!editing && link) {
        button('Open', () => open(link.target, link.wiki)).title = link.target
        button('Edit link', () => {
          view.dispatch({ effects: editLink.of(linkTools(view.state, link, true, { open, exists })) })
        })
        return { dom, offset }
      }
      const input = document.createElement('input')
      input.type = 'text'
      input.placeholder = link?.wiki ? 'Note or path' : 'URL or path'
      input.setAttribute('aria-label', 'Link destination')
      input.value = link?.target ?? ''
      input.required = true
      input.autocomplete = 'off'
      input.spellcheck = false
      dom.append(input)
      function finish(insert?: string) {
        view.dispatch({
          effects: editLink.of(null),
          changes: insert === undefined ? undefined : { from, to, insert },
          selection: insert === undefined ? undefined : { anchor: from + insert.length },
          annotations: isolateHistory.of('full'),
          userEvent: 'input.format',
        })
        view.focus()
      }
      const label = state.sliceDoc(link?.start ?? from, link?.end ?? to)
      const save = button('Apply', () => dom.requestSubmit())
      save.className = 'folio-link-save'
      if (link && link.start !== from) button('Remove link', () => finish(label))
      dom.onsubmit = (event) => {
        event.preventDefault()
        const typed = input.value.trim()
        if (!typed) return
        if (typed === link?.target) return finish()
        const target = link?.wiki ? typed : webAddress(typed, exists)
        if (link?.wiki) {
          const path = target.replace(/[\[\]|]/g, encodeURIComponent)
          finish(link.start === from + 2 ? `[[${path}]]` : `[[${path}|${label}]]`)
        } else {
          finish(`[${label || target}](${linkAddress(target)})`)
        }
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
