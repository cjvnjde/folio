import { historyField } from '@codemirror/commands'
import { StateEffect, type EditorState, type Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { buffer } from './buffer'
import { markdownSupport } from './markdown'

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
