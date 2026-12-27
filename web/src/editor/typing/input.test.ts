// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { openEditor } from '../testing/testMount'
import { show } from '../testing/testState'
import type { EditorProps } from '../types'

const image = '![a](a.png)'

describe('typing in the open note', () => {
  // The way the browser reports it. Without a handler, the text goes where the caret is.
  async function typed(marked: string, text: string, props: Partial<EditorProps> = {}) {
    const [before, after] = marked.split('‸')
    const editor = await openEditor(before + after, props)
    const at = before.length
    await editor.do((view) => {
      view.dispatch({ selection: { anchor: at } })
      const insert = () =>
        view.state.update({ ...view.state.replaceSelection(text), userEvent: 'input.type' })
      if (!view.state.facet(EditorView.inputHandler).some((take) => take(view, at, at, text, insert)))
        view.dispatch(insert())
    })
    const state = show(editor.view.state)
    await editor.close()
    return state
  }

  it('writes beside a picture once', async () => {
    expect(await typed(`- [ ] ‸${image}`, 'x')).toBe(`- [ ] x‸\n  ${image}`)
    expect(await typed(`- [ ] ${image}‸`, 'x')).toBe(`- [ ] ${image}\n  x‸`)
    expect(await typed(`> ‸${image}`, 'x')).toBe(`> x‸\n> ${image}`)
    expect(await typed(`> ${image}‸`, 'x')).toBe(`> ${image}\n> x‸`)
  })
})
