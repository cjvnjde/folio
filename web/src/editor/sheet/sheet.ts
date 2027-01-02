import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { loadPart } from '../../lib/lazyPart'
import { resolve } from '../../vault/links'
import { basename } from '../../vault/paths'
import { readText } from '../files/textFile'
import { expand } from '../full/openFile'
import { saveAsset } from '../media/asset'
import { fileButtons, showError, showTools } from '../parts/blockTools'
import type { Context } from '../render/markup'
import type { DrawnTab } from './drawSheet'
import type { InlineController } from './inlineSheet'
import { tabInFormula } from './places'
import { cellName } from './range'

// A sheet in a note: a window onto its cells, which shows what the formulas give. Cells can be
// edited directly inline like a regular table, or opened at full size over the page.

/** What it needs of a note. An older version that only shows has less. */
type SheetContext = Pick<Context, 'signal' | 'showTools'> & {
  props: Pick<Context['props'], 'assetURL'> &
    Partial<Pick<Context['props'], 'entries' | 'onError' | 'editAsset'>>
} & Partial<Pick<Context, 'lookups' | 'editEmbed'>>

/** Draws the words of a cell with a link, or nothing if nobody can follow it here. */
export type DrawLink = (target: string, wiki: boolean) => HTMLElement | undefined

/** In a note, a long sheet shows its start. */
const inNote = { rows: 60, columns: 40 }
/** The tab that was open last in the window of each file. */
const openTabs = new Map<string, string>()

function windowOf(id: string, tabs: DrawnTab[]) {
  const scroller = document.createElement('div')
  scroller.className = 'drawn-sheet-window'
  const show = ({ name, table, rows }: DrawnTab) => {
    openTabs.set(id, name)
    scroller.replaceChildren(table)
    if (rows > inNote.rows) {
      const more = document.createElement('span')
      more.className = 'fr-more'
      more.textContent = `The first ${inNote.rows} of ${rows.toLocaleString()} rows.`
      scroller.append(more)
    }
  }
  const first = tabs.find(({ name }) => name === openTabs.get(id)) ?? tabs[0]
  if (first) show(first)
  if (tabs.length < 2) return [scroller]
  const bar = document.createElement('div')
  bar.className = 'drawn-tabs'
  bar.role = 'tablist'
  for (const tab of tabs) {
    const button = document.createElement('button')
    button.type = 'button'
    button.role = 'tab'
    button.textContent = tab.name
    button.ariaSelected = String(tab === first)
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = () => {
      for (const other of bar.children) other.ariaSelected = String(other === button)
      show(tab)
    }
    bar.append(button)
  }
  return [scroller, bar]
}

/** A sheet in a note. It shows each new version of the file, and of those that it takes cells from. */
export async function sheetWindow(
  host: HTMLElement,
  entry: Pick<Entry, 'id' | 'path'>,
  ctx: SheetContext,
  { open, link, text: version }: { open?: () => void; link?: DrawLink; text?: string } = {},
) {
  const { props, signal, lookups } = ctx
  const { id, path } = entry
  const name = basename(path)
  host.className = 'fr-text fr-preview fr-sheet'
  host.role = 'group'
  host.ariaLabel = name
  const body = document.createElement('span')
  body.className = 'fr-projection'
  host.replaceChildren(body)
  let currentEntries = props.entries ?? []
  let inline: InlineController | undefined
  let loadingInline: Promise<InlineController> | undefined
  const canInline = Boolean(ctx.editEmbed && props.editAsset && version === undefined)
  const change =
    ctx.editEmbed &&
    (() => {
      const place = inline?.place()
      void (inline ? inline.flush() : Promise.resolve()).then(() => {
        if (!signal.aborted) expand(host, entry as Entry, undefined, place ? { place } : undefined)
      })
    })
  const download = () =>
    props.assetURL(id).then(
      (url) => saveAsset(name, url),
      (error: unknown) => props.onError?.(errorMessage(error)),
    )
  const buttons = fileButtons(name, open, () => void download(), change && { subject: 'sheet', act: change })
  showTools(host, ctx.showTools, 'sheet', buttons)

  const found = new Set<string>()
  const findSheet = (target: string, entries = currentEntries) => {
    if (!lookups || found.has(target)) return resolve(target, true, path, entries)
    found.add(target)
    return lookups.find(target, true, path, entries)
  }

  async function ensureInline() {
    if (inline) return inline
    if (loadingInline) return loadingInline
    loadingInline = loadPart(import('./inlineSheet')).then(({ createInlineSheet }) => {
      const created = createInlineSheet({
        host,
        body,
        entry,
        signal,
        entries: () => currentEntries,
        find: (target) => findSheet(target),
        read: (other) => {
          if (other.id !== id) lookups?.follow(other.id, again)
          return readText(other.id, props.assetURL, signal)
        },
        save: (next) => props.editAsset!(id, async () => next),
        onError: props.onError,
        link,
        getTab: () => openTabs.get(id) ?? '',
        setTab: (tabName) => void openTabs.set(id, tabName),
        onLeave: (tabs) => {
          if (tabs) body.replaceChildren(...windowOf(id, tabs))
          else again(currentEntries)
        },
      })
      inline = created
      return created
    })
    try {
      return await loadingInline
    } finally {
      loadingInline = undefined
    }
  }

  if (canInline) {
    host.classList.add('opens')
    body.addEventListener('mousedown', (event) => {
      if (inline?.isActive()) return
      const { target } = event
      if (!(target instanceof Element) || !target.closest('td') || target.closest('button, a')) return
      // Keep CodeMirror from moving the editor caret onto the widget on the first click.
      event.stopPropagation()
    })
    body.addEventListener('click', (event) => {
      if (inline?.isActive()) return
      const { target } = event
      if (!(target instanceof Element) || !target.closest('td') || target.closest('button, a')) return
      if (getSelection()?.isCollapsed === false) return
      event.preventDefault()
      event.stopPropagation()
      const [row, column] = target.closest('td')!.dataset.cell!.split(':').map(Number)
      void ensureInline().then((ctrl) => ctrl.activate(row, column, false))
    })
    body.addEventListener('dblclick', (event) => {
      if (inline?.isActive()) return
      const { target } = event
      if (!(target instanceof Element) || !target.closest('td') || target.closest('button, a')) return
      event.preventDefault()
      event.stopPropagation()
      const [row, column] = target.closest('td')!.dataset.cell!.split(':').map(Number)
      void ensureInline().then((ctrl) => ctrl.activate(row, column, true))
    })
  } else if (change) {
    host.classList.add('opens')
    body.addEventListener('click', (event) => {
      const { target } = event
      if (!(target instanceof Element) || !target.closest('td') || target.closest('button, a')) return
      if (getSelection()?.isCollapsed === false) return
      event.preventDefault()
      event.stopPropagation()
      const at = target.closest('td')!.dataset.cell!
      expand(host, entry as Entry, undefined, { place: placeOf(openTabs.get(id)!, at) })
    })
  }
  let newest = 0
  async function draw(entries = props.entries ?? []) {
    currentEntries = entries
    const turn = ++newest
    const [{ drawFile }, text] = await Promise.all([
      loadPart(import('./sheetDrawing')),
      version ?? readText(id, props.assetURL, signal),
    ])
    signal.throwIfAborted()
    if (inline?.isActive()) {
      inline.sync(text)
      return
    }
    const tabs = await drawFile(text, {
      ...inNote,
      path,
      entries,
      find: (target) => findSheet(target, entries),
      read(other) {
        lookups?.follow(other.id, again)
        return readText(other.id, props.assetURL, signal)
      },
      link,
    })
    signal.throwIfAborted()
    if (turn === newest && !inline?.isActive()) body.replaceChildren(...windowOf(id, tabs))
  }
  const again = (entries: Entry[]) =>
    void draw(entries).catch((error: unknown) => signal.aborted || props.onError?.(errorMessage(error)))
  lookups?.follow(id, again)
  try {
    await draw()
  } catch (error) {
    if (!signal.aborted) showError(body, error)
  }
}

function placeOf(tab: string, cell: string) {
  const [row, column] = cell.split(':').map(Number)
  return `${tabInFormula(tab)}!${cellName(row, column)}`
}
