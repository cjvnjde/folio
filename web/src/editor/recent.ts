import { history, historyField, isolateHistory } from '@codemirror/commands'
import { StateEffect, EditorState, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { Patch } from '../markdown/passages'
import { buffer, BufferText, exact, Snapshots } from './text/buffer'
import { markdownSupport } from '../markdown/grammar'

type Page = {
  state: EditorState
  viewport: EditorView['viewport']
  scroll: StateEffect<unknown>
}

// Owned by a single mounted workspace. Cache parsing and undo, never a live
// view, event handlers or the source of truth for a document.
export class RecentEditors {
  private pages = new Map<string, Page>()

  remember(id: string, page: Page) {
    this.pages.delete(id)
    if (page.state.doc.length > 512_000) return
    const state = page.state.update({
      effects: StateEffect.reconfigure.of([buffer, historyField, markdownSupport]),
    }).state
    this.pages.set(id, { ...page, state })
    if (this.pages.size > 6) this.pages.delete(this.pages.keys().next().value!)
  }

  // Stage background edits in a real editor state. Publish its undo stack
  // only after the normal outbox accepts the corresponding source. Patches for an
  // older text find their passages in this one like in an open editor.
  prepare(id: string, text: string, patches: Patch[], older = text) {
    const source = new BufferText(text)
    const change = new Snapshots().prepare(older, patches, source)
    if (!change) throw new Error('The proposed change no longer matches the note.')
    const page = this.pages.get(id)
    const base =
      page?.state.field(buffer).text === text
        ? page.state
        : EditorState.create({
            doc: text,
            extensions: [buffer.init(() => source), history(), markdownSupport],
          })
    const state = base.update({
      changes: change.edits,
      effects: exact.of(change.source),
      annotations: isolateHistory.of('full'),
      userEvent: 'input.ai',
    }).state
    return {
      text: change.source.text,
      remember: () =>
        this.remember(id, {
          state,
          viewport: { from: 0, to: 0 },
          scroll: EditorView.scrollIntoView(0),
        }),
    }
  }

  take(id: string, text: string) {
    const page = this.pages.get(id)
    this.pages.delete(id)
    if (!page || page.state.field(buffer).text !== text) return
    return {
      viewport: page.viewport,
      scroll: page.scroll,
      restore: (extensions: Extension) =>
        page.state.update({ effects: StateEffect.reconfigure.of(extensions) }).state,
    }
  }
}
