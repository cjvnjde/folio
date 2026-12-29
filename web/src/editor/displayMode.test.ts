// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { settled } from './testing/testNote'
import { openEditor } from './testing/testMount'

const file = (path: string, revision = 1): Entry => ({
  kind: path.endsWith('.md') ? 'note' : 'asset',
  id: path,
  path,
  hash: `${path}@${revision}`,
  revision,
  size: 10,
})

async function openIn(entries: Entry[], text: string) {
  const own = entries[0]
  const read = vi.fn(async (id: string) => ({ ...file(id), text: 'from ' + id, threads: [] }))
  const note = await openEditor(text, {
    doc: { ...own, text, threads: [] },
    entries,
    read,
    assetURL: async () => 'data:,',
  })
  await settled()
  return {
    ...note,
    /** Whether the editor draws anything anew for this list of files. */
    async redraws(next: Entry[]) {
      const { state } = note.view
      await note.update({ entries: next })
      await settled()
      return note.view.state !== state
    },
  }
}

describe('the files that the editor knows', () => {
  const own = file('Own.md'),
    other = file('Other.md'),
    picture = file('cat.png')

  it('stay the same when only the open note was saved', async () => {
    const note = await openIn(
      [own, other, picture],
      'A [[Other]] and [[Gone]]\n\n![[cat.png]]\n\n|A|\n|-|\n|b|',
    )
    expect(await note.redraws([file('Own.md', 2), other, picture])).toBe(false)
    expect(await note.redraws([file('Own.md', 3), other, picture])).toBe(false)
    await note.close()
  })

  it.each([
    ['another file changed', [own, file('Other.md', 2), picture]],
    ['a file is new', [own, other, picture, file('Gone.md')]],
    ['a file is gone', [own, other]],
    ['the open note moved', [{ ...own, path: 'Moved.md' }, other, picture]],
    ['the open note is in the trash', [{ ...own, deleted: true }, other, picture]],
  ])('are new when %s', async (_, entries) => {
    const note = await openIn([own, other, picture], 'A [[Other]] and [[Gone]]')
    expect(await note.redraws(entries)).toBe(true)
    await note.close()
  })

  it('are new after each save of a note that shows a part of itself', async () => {
    const note = await openIn([own, other], '# Part\n\nold words\n\n# Copy\n\n![[#Part]]')
    const block = () => note.host.querySelector('.folio-rendered')!.textContent
    await vi.waitUntil(() => block().includes('old words'))
    await note.do((view) => view.dispatch({ changes: { from: 8, to: 11, insert: 'new' } }))
    await note.update({ entries: [file('Own.md', 2), other] })
    await settled()
    expect(block()).toContain('new words')
    await note.close()
  })
})

it('asks in an empty project note for free text, also after a new name', async () => {
  const note = await openIn([file('Trips/Plan.md'), file('Templates/Trip.md')], '')
  const rename = (path: string) => note.update({ doc: { ...file(path), text: '', threads: [] } })
  const shown = () => [
    note.host.querySelector('.cm-placeholder')!.textContent,
    note.host.querySelectorAll('.folio-templates button').length,
  ]
  expect(shown()).toEqual(['Write, or type / for commands', 1])
  await rename('Trips/🧳 Project.md')
  expect(shown()).toEqual(['Write what the assistant should always know here', 0])
  await rename('Trips/Plan.md')
  expect(shown()).toEqual(['Write, or type / for commands', 1])
  await note.close()
})

it.each([
  ['only the marker of a heading', [0, 4], [4, 4]],
  ['only the marks of bold text', [16, 18], [18, 18]],
  ['a marker with its text', [0, 9], [0, 9]],
])('goes from Source to Live Preview with a selection of %s', async (_, [anchor, head], now) => {
  const note = await openIn([file('Own.md')], '### bluff\n\nsome **bold** text')
  await note.update({ source: true })
  await note.do((view) => view.dispatch({ selection: { anchor, head }, userEvent: 'select.pointer' }))
  const { main } = note.view.state.selection
  expect([main.anchor, main.head]).toEqual([anchor, head])
  await note.update({ source: false })
  const { main: shown } = note.view.state.selection
  // Nobody could see it if nothing but hidden marks was selected.
  expect([shown.anchor, shown.head]).toEqual(now)
  await note.close()
})
