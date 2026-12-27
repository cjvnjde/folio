// @vitest-environment jsdom
import { ChangeSet } from '@codemirror/state'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { exchangeSizes } from '../../sync/exchangeSizes'
import { FakeServer, session } from '../../sync/testing'
import { mapSizes, PreviewSizes } from './resize'

describe('rendered previews', () => {
  it('keeps the surviving duplicate image’s dimensions when deleting the first occurrence', () => {
    const image = '![[photo.jpg]]'
    const first = { from: 0, to: image.length, kind: 'embed', width: 96, height: 64 }
    const from = image.length + 1
    const second = { ...first, from, to: from + image.length, width: 480, height: 320 }
    const remove = ChangeSet.of({ from: 0, to: from }, second.to)
    expect(mapSizes([first, second], remove)).toEqual([{ ...first, width: 480, height: 320 }])
  })

  it('keeps a resized diagram attached across edits before, inside, and just after it', () => {
    const diagram = '```mermaid\ngraph TD\nA-->B\n```'
    const size = { from: 0, to: diagram.length, kind: 'mermaid', width: 500, height: 1400 }
    const edits = ChangeSet.of(
      [
        { from: 0, insert: 'title\n' },
        { from: diagram.indexOf('B'), insert: 'next' },
        { from: diagram.length, insert: '\nmore' },
      ],
      diagram.length,
    )
    expect(mapSizes([size], edits)).toEqual([{ ...size, from: 6, to: diagram.length + 10 }])
  })
})

const pictures = '![a](a.png) ![b](b.png)'

describe('the size of a row of pictures', () => {
  const row = { from: 0, to: 23, kind: 'gallery', width: 0, height: 300 }
  const heights = (sizes: PreviewSizes, to: number) => sizes.get(0, 'gallery', to)?.height

  it('stays with the row when a picture is put in front of it', () => {
    const sizes = new PreviewSizes('front', pictures)
    sizes.set(row.from, row.to, row.kind, row)
    sizes.map(ChangeSet.of({ from: 0, insert: '![c](c.png) ' }, 23), '![c](c.png) ' + pictures)
    expect(heights(sizes, 35)).toBe(300)
    sizes.set(0, 35, 'gallery', { width: 0, height: 200 })
    expect(heights(sizes, 35)).toBe(200)
    sizes.set(0, 35, 'gallery')
    expect(heights(sizes, 35)).toBeUndefined()
  })

  it('leaves alone the size that a picture has without the others', () => {
    const sizes = new PreviewSizes('alone', pictures)
    sizes.set(0, 11, 'embed', { width: 200, height: 0 })
    sizes.set(row.from, row.to, row.kind, row)
    sizes.map(ChangeSet.of({ from: 11, to: 23 }, 23), '![a](a.png)')
    expect(sizes.get(0, 'embed')?.width).toBe(200)
  })
})

// Several tabs with the same note. As in the browser, only the others hear of a change.
describe('sizes in several tabs', () => {
  const one = '![a](assets/a.png)'
  const note = `One\n\n${one}\n\n| a |\n| - |\n\n![[b.png]]\n`
  const at = (text: string, part: string) => [text.indexOf(part), text.indexOf(part) + part.length] as const
  const width = (sizes: PreviewSizes, text: string, part: string, kind = 'embed') =>
    sizes.get(...([text.indexOf(part), kind] as const))?.width

  let tabs = 0
  function open(text: string, id = `tabs ${tabs}`) {
    const sizes = new PreviewSizes(id, text)
    const key = `folio.previewSizes.${id}`
    onTestFinished(sizes.watch())
    return {
      sizes,
      width: (part: string, kind?: string) => width(sizes, text, part, kind),
      choose(part: string, width: number, kind = 'embed') {
        sizes.set(...at(text, part), kind, { width, height: 0 })
      },
      edit(from: number, to: number, insert: string) {
        const changes = ChangeSet.of({ from, to, insert }, text.length)
        text = text.slice(0, from) + insert + text.slice(to)
        sizes.map(changes, text)
      },
      // The browser tells the other tabs.
      hears: () => window.dispatchEvent(new StorageEvent('storage', { key })),
    }
  }
  beforeEach(() => {
    vi.useFakeTimers()
    tabs++
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a size at once that is chosen, changed or taken away in another one', () => {
    const [first, second] = [open(note), open(note)]
    const drawn = vi.fn()
    second.sizes.listen(drawn)
    first.choose(one, 300)
    second.hears()
    expect(second.width(one)).toBe(300)
    expect(drawn).toHaveBeenCalled()
    second.choose(one, 200)
    first.hears()
    expect(first.width(one)).toBe(200)
    const [from, to] = at(note, one)
    first.sizes.set(from, to, 'embed')
    second.hears()
    expect(second.width(one)).toBeUndefined()
  })

  it('never takes back what another one chose', () => {
    const [first, second] = [open(note), open(note)]
    first.choose(one, 300)
    // This one did not hear of it yet, as a tab in the background.
    second.choose('![[b.png]]', 150)
    second.choose('| a |\n| - |', 500, 'table')
    first.edit(0, 0, 'More\n')
    vi.advanceTimersByTime(600)
    const later = open(note)
    expect(['![[b.png]]', one].map((part) => later.width(part))).toEqual([150, 300])
    expect(later.width('| a |\n| - |', 'table')).toBe(500)
  })

  it('keeps its own places while the text of the other one is further', () => {
    const [first, second] = [open(note), open(note)]
    first.choose(one, 300)
    second.hears()
    first.edit(0, 0, 'Some more text above\n\n')
    vi.advanceTimersByTime(600)
    second.hears()
    expect(second.width(one)).toBe(300)
    second.edit(0, 0, 'Some more text above\n\n')
    expect(second.width(one)).toBe(300)
    expect(first.width(one)).toBe(300)
  })

  it('waits for a block that is not in the text yet', () => {
    const [first, second] = [open(note), open(note)]
    const added = '![c](c.png)\n\n'
    first.edit(0, 0, added)
    first.choose('![c](c.png)', 120)
    second.hears()
    second.choose('![[b.png]]', 150)
    second.edit(0, 0, added)
    expect(second.width('![c](c.png)')).toBe(120)
  })

  it('gives a size to the block that has it, wherever the note was changed since', () => {
    const picture = '![[b.png]]'
    const first = open(note)
    first.choose(picture, 150)
    first.choose('| a |\n| - |', 500, 'table')
    for (const text of [
      '![new](new.png)\n\n' + note,
      note.replace(one, ''),
      note.replace(picture, '![b](photos/b.png)'),
    ]) {
      const later = open(text)
      expect(later.width(text.includes(picture) ? picture : '![b](photos/b.png)')).toBe(150)
      expect(later.width('| a |\n| - |', 'table')).toBe(500)
      if (text.includes(one)) expect(later.width(one)).toBeUndefined()
      if (text.includes('new.png')) expect(later.width('![new](new.png)')).toBeUndefined()
    }
    const without = open(note.replace(picture, '![[c.png]]'))
    expect(without.width('![[c.png]]')).toBeUndefined()
  })

  it('tells the same picture in two places apart', () => {
    const twice = `${one}\n\nText\n\n${one} \n`
    const second = twice.lastIndexOf(one)
    open(twice).sizes.set(second, second + one.length, 'embed', { width: 90, height: 0 })
    const text = 'Longer than before.\n\n' + twice
    const later = open(text)
    expect(later.width(one)).toBeUndefined()
    expect(later.sizes.get(text.lastIndexOf(one), 'embed')?.width).toBe(90)
  })

  it('reads what an older version kept, and marks it', () => {
    const key = `folio.previewSizes.tabs ${tabs}`
    const [from, to] = at(note, one)
    localStorage.setItem(key, JSON.stringify([{ from, to, kind: 'embed', width: 300, height: 0 }]))
    const first = open(note)
    expect(first.width(one)).toBe(300)
    first.edit(0, 0, 'More\n')
    vi.advanceTimersByTime(600)
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject([{ file: 'a.png', nth: 0, from: from + 5 }])
    expect(open('A lot more\n\n' + note).width(one)).toBe(300)
  })
})

// The note itself is synced apart from them, so a device can have another text than the one where
// a size was chosen.
describe('sizes from another device', () => {
  const one = '![a](a.png)'
  let notes = 0
  let server: FakeServer
  beforeEach(() => {
    notes++
    localStorage.clear()
    server = new FakeServer(session('devices'))
  })
  afterEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
  })
  const sync = () => exchangeSizes('vault', new AbortController().signal)
  /** Another device chose a width for the picture with this name. */
  const elsewhere = (id: string, file: string, width: number, nth = 0, from = 0) =>
    server.resize({
      entry: `devices ${notes}`,
      id,
      place: { kind: 'embed', from, to: from + one.length, file, nth },
      size: { width, height: 0 },
    })
  function open(text: string) {
    const sizes = new PreviewSizes(`devices ${notes}`, text)
    onTestFinished(sizes.watch())
    return {
      sizes,
      width: (from: number) => sizes.get(from, 'embed')?.width,
      edit(at: number, insert: string) {
        const changes = ChangeSet.of({ from: at, insert }, text.length)
        text = text.slice(0, at) + insert + text.slice(at)
        sizes.map(changes, text)
      },
    }
  }

  it('show at once, and go there', async () => {
    const note = open(`Text\n\n${one}\n`)
    elsewhere('theirs', 'a.png', 300)
    const drawn = vi.fn()
    note.sizes.listen(drawn)
    await sync()
    expect(note.width(6)).toBe(300)
    expect(drawn).toHaveBeenCalledTimes(1)
    note.sizes.set(6, 6 + one.length, 'embed', { width: 200, height: 0 })
    await sync()
    expect(server.sizes).toMatchObject([{ id: 'theirs', place: { from: 6 }, size: { width: 200 } }])
    note.sizes.set(6, 6 + one.length, 'embed')
    await sync()
    expect(server.sizes).toMatchObject([{ id: 'theirs', size: undefined }])
  })

  it('leave one for each block, when two devices chose one', async () => {
    const note = open(one)
    note.sizes.set(0, one.length, 'embed', { width: 200, height: 0 })
    await sync()
    // It did not know of the other one.
    elsewhere('later', 'a.png', 300)
    await sync()
    expect(note.width(0)).toBe(300)
    note.edit(0, 'Text\n\n')
    note.sizes.set(6, 6 + one.length, 'embed', { width: 310, height: 0 })
    await sync()
    expect(server.sizes.flatMap(({ size }) => size?.width ?? [])).toEqual([310])
  })

  it('wait for their block, and leave the size of another one alone', async () => {
    const note = open(one)
    note.sizes.set(0, one.length, 'embed', { width: 200, height: 0 })
    await sync()
    elsewhere('second', 'a.png', 90, 1, 13)
    elsewhere('unknown', 'b.png', 80)
    await sync()
    expect(note.width(0)).toBe(200)
    note.edit(one.length, `\n\n${one}\n\n![b](b.png)`)
    expect([note.width(0), note.width(13), note.width(26)]).toEqual([200, 90, 80])
  })

  it('take little room, also of a picture that is all in its address', async () => {
    const whole = `![a](data:image/png;base64,${'A'.repeat(20000)})`
    const table = `| ${'🙂'.repeat(150)} |\n| - |`
    const text = `${whole}\n\n${table}`
    const note = open(text)
    note.sizes.set(0, whole.length, 'embed', { width: 200, height: 0 })
    note.sizes.set(whole.length + 2, text.length, 'table', { width: 300, height: 0 })
    await sync()
    expect(JSON.stringify(server.sizes).length).toBeLessThan(2000)
    expect(JSON.stringify(server.sizes)).not.toContain('\\ud')
    localStorage.clear()
    await sync()
    const later = open(`More\n\n${text}`)
    expect(later.width(6)).toBe(200)
    expect(later.sizes.get(whole.length + 8, 'table')?.width).toBe(300)
  })

  it('learn where their block is after an edit', async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const twice = `${one}\n\n${one}`
    const note = open(twice)
    note.sizes.set(13, 13 + one.length, 'embed', { width: 200, height: 0 })
    await sync()
    note.edit(0, `${one}\n\n`)
    vi.advanceTimersByTime(600)
    await sync()
    expect(server.sizes).toMatchObject([{ place: { from: 26, nth: 2 }, size: { width: 200 } }])
    // An edit somewhere else is nothing to tell, as the block is still found.
    const cursor = server.sizeCursor
    note.edit(0, 'Text\n\n')
    vi.advanceTimersByTime(600)
    await sync()
    expect(server.sizeCursor).toBe(cursor)
  })
})

it('remembers how far a gallery is scrolled when text is added above it', () => {
  const text = 'x'.repeat(20)
  const sizes = new PreviewSizes('note', text)
  sizes.scrolled.set(10, 240)
  sizes.map(ChangeSet.of({ from: 0, insert: 'above\n' }, 20), 'above\n' + text)
  expect(sizes.scrolled.get(16)).toBe(240)
  expect(sizes.scrolled.get(10)).toBeUndefined()
})

it('keeps the places of blocks free when their note opens again', () => {
  const view = '```folio-view\nlayout: board\n```'
  new PreviewSizes('trips', view).measure(view, 270)
  expect(new PreviewSizes('trips', view).measure(view)).toBe(270)
  // The same block can show something else in another note.
  expect(new PreviewSizes('plans', view).measure(view)).toBeUndefined()
})
