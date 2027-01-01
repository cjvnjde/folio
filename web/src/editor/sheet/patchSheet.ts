import { parseSheet, printSheet, type SheetFile, type Tab } from './sheetFile'

// What the assistant changed, made in the sheet as it is now. It worked on an older version, and
// the owner can have gone on since. The server does the same for two devices, and more of it:
// internal/sheet/merge.go.

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const changed = () => new Error('The sheet changed too much meanwhile. Try again.')

type Named = Record<string, unknown>

/** Changes what differs between two versions of an object. What the owner changed meanwhile stays. */
function patchValues<T extends object>(now: T, before: T, after: T, strict = false) {
  if (same(now, after)) return now
  const [live, old, next] = [now, before, after] as Named[]
  for (const name of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (same(old[name], next[name])) continue
    if (!same(live[name], old[name])) {
      if (strict) throw changed()
      continue
    }
    if (next[name] === undefined) delete live[name]
    else live[name] = next[name]
  }
  return now
}

const parts = ['columns', 'rows', 'cells', 'arrays', 'links', 'looks'] as const

function patchTab(now: Tab, before: Tab, after: Tab): Tab {
  // Rows or columns moved, so a cell with the same name is another one.
  if (before.layout !== after.layout) {
    if (!same(now, before)) throw changed()
    return after
  }
  if (now.layout !== before.layout) throw changed()
  const rest = (tab: Tab) => Object.fromEntries(Object.entries(tab).filter(([name]) => !isPart(name)))
  const tab = patchValues(rest(now), rest(before), rest(after)) as unknown as Tab
  for (const part of parts) {
    // Ranges can overlap, so a look only fits what it was made for.
    const strict = part === 'looks' || part === 'arrays'
    Object.assign(tab, {
      [part]: patchValues({ ...now[part] }, before[part] ?? {}, after[part] ?? {}, strict),
    })
  }
  return tab
}
const isPart = (name: string) => (parts as readonly string[]).includes(name)

/** The names of ranges and functions by what tells them apart. */
const byName = (list: SheetFile['names'] = []) =>
  Object.fromEntries(list.map((one) => [`${one.tab ?? ''}!${one.name.toLowerCase()}`, one]))

/** The text of a sheet with the changes that were made from one version to another. */
export function patchSheet(text: string, before: string, after: string) {
  if (text === before) return after
  const [now, old, next] = [text, before, after].map(parseSheet)
  const find = (tabs: Tab[], id: string) => tabs.find((tab) => tab.id === id)
  const tabs = now.tabs.flatMap((tab) => {
    const was = find(old.tabs, tab.id)
    const will = find(next.tabs, tab.id)
    if (was && will) return patchTab(tab, was, will)
    if (was && !same(tab, was)) throw changed()
    return was ? [] : tab
  })
  for (const tab of next.tabs) {
    if (find(now.tabs, tab.id)) continue
    // The owner deleted it, or added another one with this name.
    if (find(old.tabs, tab.id) || tabs.some(({ name }) => name.toLowerCase() === tab.name.toLowerCase()))
      throw changed()
    tabs.push(tab)
  }
  const names = patchValues(byName(now.names), byName(old.names), byName(next.names))
  return printSheet({ ...now, names: Object.values(names), tabs })
}
