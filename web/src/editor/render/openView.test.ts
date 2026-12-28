// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { Text } from '@codemirror/state'
import { runScopeHandlers } from '@codemirror/view'
import { act } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import { insertBlock } from '../insert/insert'
import { blockAt, editView, keepSettings } from './openView'
import { openView } from '../text/presentation'
import { setView } from '../text/reveal'
import { openNote, settled } from '../testing/testNote'
import type { EditorProps } from '../types'

const files: Record<string, string> = {
  'Projects/Alpha.md': '---\nstatus: Active\npriority: 2\ntags: [work, home]\n---\n- [ ] Call',
  'Projects/Beta.md': '---\nstatus: Done\npriority: 10\n---\n- [x] Write',
  'Tea.md': '---\nstatus: Active\n---\n',
}
const entries = Object.keys(files).map((path): Entry => ({
  kind: 'note',
  path,
  id: path,
  revision: 1,
  hash: path,
  size: 1,
}))
const read = async (id: string) => ({ id, path: id, text: files[id] })

const yaml = 'source: notes # what to list\nlayout: table\ncolumns: [note, status]'
const block = (source = yaml) => '```folio-view\n' + source + '\n```'

async function openWith(text: string, props: Partial<EditorProps> = {}) {
  // These tests tell React when to draw, until the note goes away.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const note = await act(() =>
    openNote(text, { entries, read: read as unknown as EditorProps['read'], ...props }),
  )
  const { view } = note
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
  const run = (action: () => unknown) =>
    act(async () => {
      action()
      await settled()
    })
  // React takes the menus away itself.
  onTestFinished(async () => {
    await run(() => view.dispatch({ effects: setView.of(null) }))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  })
  return {
    ...note,
    find,
    all,
    /** What is on the page of the view. */
    shown: () => find('.fr-view .fr-body')!.innerHTML.replace(/<[^>]*>/g, ' '),
    isOpen: () => !!view.state.facet(openView),
    do: run,
    /** Presses the button with this name in the toolbar or its menu. */
    press(name: string) {
      const button = all('.view-tools button, .view-menu button').find(
        (one) =>
          (one.ariaLabel ?? one.querySelector('span')?.textContent) === name ||
          one.textContent.trim() === name,
      )
      if (!button) throw new Error('No button “' + name + '”')
      return run(() => button.click())
    },
    key(key: string, modifiers: KeyboardEventInit = {}) {
      const target = document.activeElement
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
      return run(() => target?.dispatchEvent(event))
    },
  }
}

describe('blockAt', () => {
  const at = (text: string, from = 0, to = text.length) => blockAt(Text.of(text.split('\n')), { from, to })

  it('finds the YAML between the fences', () => {
    expect(at(block('a: b\nc: d'))).toEqual({ kind: 'view', from: 14, to: 23, source: 'a: b\nc: d' })
    expect(at('~~~~ folio-view \na: b\n~~~~')).toMatchObject({ source: 'a: b' })
    expect(at('```folio-view\n```')).toEqual({ kind: 'view', from: 14, to: 14, source: '' })
  })

  it('finds the code of a diagram', () => {
    expect(at('```mermaid\nflowchart LR\n```')).toEqual({
      kind: 'mermaid',
      from: 11,
      to: 23,
      source: 'flowchart LR',
    })
    expect(at('~~~ Mermaid title\ngraph\n~~~')).toMatchObject({ kind: 'mermaid', source: 'graph' })
  })

  it('takes nothing else for a view', () => {
    for (const text of ['```yaml\na: b\n```', '```folio-view\na: b', '```folio-view', 'folio-view\n```', ''])
      expect(at(text)).toBeNull()
    expect(at('x' + block(), 1)).toBeNull()
  })
})

describe('the toolbar of a view', () => {
  it('opens on a click, and closes on one outside', async () => {
    const note = await openWith('Text\n\n' + block() + '\n\nMore')
    expect(note.find('.folio-view-tools')).toBeNull()
    await note.do(() => note.view.focus())
    expect(getSelection()!.rangeCount).toBe(1)
    await note.do(() => note.find('.fr-view td:last-child')!.click())
    expect(note.isOpen()).toBe(true)
    expect(note.find('.folio-view-open')).not.toBeNull()
    expect(document.activeElement).toBe(note.find('.view-tools'))
    expect(getSelection()!.rangeCount).toBe(0)
    await note.do(() => document.body.click())
    expect(note.isOpen()).toBe(false)
    expect(note.find('.folio-view-tools')).toBeNull()
    // A click in the text moves the caret there.
    await note.do(() => note.find('.fr-view td:last-child')!.click())
    await note.do(() => note.view.dispatch({ selection: { anchor: 2 } }))
    expect(note.isOpen()).toBe(false)
  })

  it('leaves the links in a view alone', async () => {
    const onLink = vi.fn()
    const note = await openWith(block(), { onLink })
    await note.do(() => note.find('.fr-view .fr-link')!.click())
    expect(onLink).toHaveBeenCalledOnce()
    expect(note.isOpen()).toBe(false)
  })

  it('opens and closes from the keyboard', async () => {
    const note = await openWith(block() + '\n\nMore')
    const { view } = note
    view.dispatch({ selection: { anchor: 0 } })
    const open = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true })
    await note.do(() => runScopeHandlers(view, open, 'editor'))
    expect(note.isOpen()).toBe(true)
    await note.key('Escape')
    expect(note.isOpen()).toBe(false)
    expect(view.state.selection.main.head).toBe(block().length + 1)
  })

  it('opens with the button in the corner', async () => {
    const note = await openWith('Text\n\n' + block() + '\n\nMore')
    await note.do(() => note.find('.fr-block-tools [aria-label="Edit view"]')!.click())
    expect(note.isOpen()).toBe(true)
    expect(document.activeElement).toBe(note.find('.view-tools'))
  })

  it('opens with a new view, but not in Source', async () => {
    const note = await openWith('')
    await note.do(() => insertBlock(note.view, 'view'))
    expect(note.isOpen()).toBe(true)
    // Taking the new view back closes it as well.
    await note.do(() => undo(note.view))
    expect(note.view.state.doc.length).toBe(0)
    expect(note.isOpen()).toBe(false)

    const source = await openWith('', { source: true })
    insertBlock(source.view, 'view')
    expect(source.isOpen()).toBe(false)
    expect(source.view.state.selection.main.head).toBe(source.view.state.doc.length)
  })

  it('changes only what was chosen, in one step to undo', async () => {
    const text = ('Text\n\n' + block() + '\n\nMore').replaceAll('\n', '\r\n')
    const note = await openWith(text)
    await note.do(() => note.find('.fr-view td:last-child')!.click())
    const widget = note.find('.folio-rendered')
    await note.press('List')
    expect(note.text()).toBe(text.replace('layout: table', 'layout: list'))
    // The view changes in its place.
    expect(note.find('.folio-rendered')).toBe(widget)
    expect(note.find('.fr-view ul.view-rows')).not.toBeNull()
    await note.press('Table')
    await note.key('z', { ctrlKey: true })
    expect(note.text()).toContain('layout: list')
    await note.key('z', { ctrlKey: true })
    expect(note.text()).toBe(text)
    await note.key('Z', { ctrlKey: true, shiftKey: true })
    expect(note.text()).toContain('layout: list')
    expect(note.isOpen()).toBe(true)
  })

  it('stays with its view when the text above changes', async () => {
    const note = await openWith('Text\n\n' + block())
    await note.do(() => editView(note.view, { from: 6, to: note.view.state.doc.length }))
    await note.do(() => note.sync('More text\n\n' + block()))
    expect(note.view.state.facet(openView)).toMatchObject({ from: 11, markdown: false })
    await note.press('List')
    expect(note.text()).toBe('More text\n\n' + block(yaml.replace('table', 'list')))
  })

  it('shows and hides the source above the view', async () => {
    const note = await openWith(block())
    await note.do(() => note.find('.fr-view td:last-child')!.click())
    await note.press('Show source')
    expect(note.view.contentDOM.textContent).toContain('# what to list')
    expect(note.view.state.facet(openView)?.markdown).toBe(true)
    await note.press('Hide source')
    expect(note.view.contentDOM.textContent).not.toContain('# what to list')
    expect(note.isOpen()).toBe(true)
  })

  it('opens the source of a view with a mistake, and works once that is gone', async () => {
    const note = await openWith(block('layout: tabel'))
    expect(note.shown()).toContain('“layout” is table, list, board, cards or calendar')
    await note.do(() => note.find('.fr-view .fr-body')!.click())
    expect(note.view.state.facet(openView)?.markdown).toBe(true)
    expect(note.view.contentDOM.textContent).toContain('layout: tabel')
    const list = note.find('.view-tools [aria-label="List"]') as HTMLButtonElement
    expect(list.disabled).toBe(true)
    await note.do(() => note.view.dispatch({ changes: { from: 22, to: 27, insert: 'table' } }))
    expect(list.disabled).toBe(false)
    expect(note.shown()).toContain('3 notes')
  })

  it('says when a view can only be changed in its source', async () => {
    const note = await openWith(block('{layout: table}'))
    expect(note.shown()).toContain('3 notes')
    await note.do(() => note.find('.fr-view td:last-child')!.click())
    expect(note.view.state.facet(openView)?.markdown).toBe(true)
    expect(note.find('.view-tools [role="status"]')!.textContent).toBe(
      'This can only be changed in its source.',
    )
  })
})

describe('the menus', () => {
  async function opened(source = yaml) {
    const note = await openWith(block(source))
    await note.do(() => editView(note.view, { from: 0, to: note.view.state.doc.length }))
    return Object.assign(note, {
      yaml: () => blockAt(note.view.state.doc, { from: 0, to: note.view.state.doc.length })!.source,
    })
  }
  const names = (elements: HTMLElement[]) => elements.map((one) => one.querySelector('span')!.textContent)

  it('choose the folder, and between notes and tasks', async () => {
    const note = await opened()
    await note.press('Notes')
    expect(names(note.all('.view-item'))).toEqual(['All folders', 'Projects'])
    await note.press('Projects')
    expect(note.yaml()).toBe(yaml + '\nfolder: Projects')
    await note.press('Tasks')
    expect(note.yaml()).toBe(
      'source: tasks # what to list\nlayout: table\ncolumns: [task, note, status]\nfolder: Projects',
    )
    expect(note.shown()).toContain('2 tasks')
  })

  it('group, order and hide', async () => {
    const note = await opened()
    await note.press('Group')
    expect(names(note.all('.view-item'))).toEqual(['None', 'Priority', 'Status', 'Tags', 'Edited', 'Folder'])
    await note.press('Status')
    expect(note.yaml()).toBe(yaml + '\ngroup: status')
    expect(names(note.all('.view-pair'))).toEqual(['Active', 'Done'])
    await note.do(() => note.find('[aria-label="Move Done"]')!.focus())
    await note.key('ArrowUp')
    expect(note.yaml()).toBe(yaml + '\ngroup: status\norder: [Done, Active]')
    expect(document.activeElement!.ariaLabel).toBe('Move Done')
    await note.press('Hide Done')
    expect(note.yaml()).toBe(yaml + '\ngroup: status\norder: [Done, Active]\nhidden: [Done]')
    await note.press('Show Done')
    expect(note.yaml()).toBe(yaml + '\ngroup: status\norder: [Done, Active]')
    await note.press('None')
    expect(note.yaml()).toBe(yaml)
  })

  it('make a board, with columns of its own', async () => {
    const note = await opened()
    await note.press('Board')
    expect(note.yaml()).toBe(yaml.replace('layout: table', 'layout: board'))
    expect(note.all('.view-column').map((one) => one.ariaLabel)).toEqual(['Active', 'Done'])
    expect(note.find('.view-tools')!.textContent).toContain('Properties')
    await note.press('Group')
    // A board always has columns.
    expect(names(note.all('.view-item'))).not.toContain('None')
    const field = note.find('[aria-label="Add a column"]') as HTMLInputElement
    field.value = 'On hold'
    await note.do(() => field.focus())
    await note.key('Enter')
    expect(note.yaml()).toContain('\norder: [Active, Done, On hold]')
    const columns = () => note.all('.view-column').map((one) => one.ariaLabel)
    expect(columns()).toEqual(['Active', 'Done', 'On hold'])

    // One that was hidden comes back when it is added again.
    await note.press('Hide On hold')
    expect(columns()).toEqual(['Active', 'Done'])
    field.value = 'On hold'
    await note.do(() => field.focus())
    await note.key('Enter')
    expect(columns()).toEqual(['Active', 'Done', 'On hold'])
    expect(note.yaml()).toContain('\norder: [Active, Done, On hold]')
    expect(note.yaml()).not.toContain('hidden')
  })

  it('keep the column of a board that becomes empty, as no step to undo', async () => {
    const texts = { ...files }
    const editNote = async (id: string, change: (text: string) => string) => {
      const before = texts[id]
      texts[id] = change(before)
      return { before, after: texts[id] }
    }
    const source = 'layout: board # by status'
    const text = ('Text\n\n' + block(source) + '\n\nMore').replaceAll('\n', '\r\n')
    const note = await openWith(text, {
      read: (async (id: string) => ({ id, path: id, text: texts[id] })) as unknown as EditorProps['read'],
      editNote,
    })
    const columns = () => note.all('.view-column').map((one) => one.ariaLabel)
    expect(columns()).toEqual(['Active', 'Done'])
    await note.do(() => note.find('[aria-label="Move “Beta”"]')!.click())
    await note.do(() =>
      note
        .all('[role=menuitemradio]')
        .find((one) => one.textContent === 'Active')!
        .click(),
    )
    expect(texts['Projects/Beta.md']).toContain('status: Active\n')
    expect(columns()).toEqual(['Active', 'Done'])
    const kept = text.replace(source, source + '\r\norder: [Active, Done]')
    expect(note.text()).toBe(kept)
    undo(note.view)
    expect(note.text()).toBe(kept)
  })

  it('write down what somebody chose in the view itself, as a step to undo', async () => {
    const note = await openWith(block('layout: board'))
    const keep = (order: string[]) =>
      note.do(() => keepSettings(note.view, { from: 0, to: note.view.state.doc.length }, { order }, true))
    await keep(['Done', 'Active'])
    expect(note.all('.view-column').map((one) => one.ariaLabel)).toEqual(['Done', 'Active'])
    expect(note.text()).toBe(block('layout: board\norder: [Done, Active]'))
    expect(document.activeElement).toBe(note.view.contentDOM)
    await note.do(() => undo(note.view))
    expect(note.text()).toBe(block('layout: board'))
    expect(note.all('.view-column').map((one) => one.ariaLabel)).toEqual(['Active', 'Done'])
  })

  it('make a calendar, with a date that the notes have', async () => {
    const note = await opened('source: notes\nlayout: table')
    await note.press('Calendar')
    // No note has the property date, and none has another one with a day.
    expect(note.yaml()).toBe('source: notes\nlayout: calendar')
    await note.press('Date')
    expect(names(note.all('.view-item'))).toEqual(['Date', 'Edited'])
    await note.press('Edited')
    expect(note.yaml()).toBe('source: notes\nlayout: calendar\ndate: edited')
    await note.press('Table')
    expect(note.yaml()).toBe('source: notes\nlayout: table\ndate: edited')
  })

  it('add, move and remove columns', async () => {
    const note = await opened()
    await note.press('Columns')
    expect(names(note.all('.view-pair'))).toEqual(['Note', 'Status'])
    expect(names(note.all('.view-item'))).toEqual(['Priority', 'Tags', 'Edited', 'Folder', 'Path'])
    await note.press('Priority')
    expect(note.yaml()).toContain('columns: [note, status, priority]')
    await note.do(() => note.find('[aria-label="Move Priority"]')!.focus())
    await note.key('ArrowUp')
    expect(note.yaml()).toContain('columns: [note, priority, status]')
    expect(document.activeElement).toBe(note.find('[aria-label="Move Priority"]'))
    await note.press('Remove Note')
    await note.press('Remove Status')
    expect(note.yaml()).toContain('columns: [priority]')
    // A view needs a column.
    expect((note.find('[aria-label="Remove Priority"]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('filter by a value that the notes have', async () => {
    const note = await opened()
    await note.press('Filter')
    // Folders are chosen with the notes.
    expect(names(note.all('.view-item'))).toEqual(['Note', 'Priority', 'Status', 'Tags'])
    await note.press('Status')
    expect(note.all('.view-item').map((one) => one.textContent)).toEqual(['Active2', 'Done1'])
    await note.press('Active')
    expect(note.yaml()).toBe(yaml + '\nfilters: {status: Active}')
    expect(note.shown()).toContain('2 notes')
    expect(note.find('.view-count')!.textContent).toBe('1')
    await note.press('Priority')
    // A number stays one.
    await note.press('10')
    expect(note.yaml()).toBe(yaml + '\nfilters: {status: Active, priority: 10}')
    expect(note.shown()).toContain('No matching notes')
    await note.press('Remove filter Status')
    await note.press('Remove filter Priority')
    expect(note.yaml()).toBe(yaml)
  })

  it('sort by a column in both directions', async () => {
    const note = await opened()
    await note.press('Sort')
    await note.press('Priority')
    expect(note.yaml()).toBe(yaml + '\nsort: priority')
    await note.press('Descending')
    expect(note.yaml()).toBe(yaml + '\nsort: -priority')
    await note.press('Note')
    expect(note.yaml()).toBe(yaml + '\nsort: -note')
  })
})
