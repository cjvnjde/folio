import { flushSync } from 'react-dom'
import { DynamicView, type ViewParts } from './DynamicView'
import { glide } from '../parts/glide'
import { render, unmount } from '../parts/reactWidget'
import { viewActions, type ViewActions, type ViewProps } from './viewActions'
import { OtherNotes, selectRows } from './views'
import { readSettings, type KeepSettings, type Layout } from './viewSettings'
import './viewRows.css'

interface Drawing {
  /** React draws in here. An error message can take its place in the host. */
  box: HTMLElement
  source: string
  props: ViewProps
  actions: ViewActions
  keep?: KeepSettings
  /** What is shown now. */
  layout?: Layout
  /** Where an item was dropped, to slide from there. */
  dropped?: { id: string; rect: DOMRect }
  slideFrom: ViewParts['slideFrom']
  /** The last drawing that was started. It takes over from the others. */
  turn?: symbol
}
const drawings = new WeakMap<HTMLElement, Drawing>()

function start(
  host: HTMLElement,
  props: ViewProps,
  others: OtherNotes,
  signal: AbortSignal,
  keep?: KeepSettings,
) {
  const box = document.createElement('div')
  const drawing: Drawing = {
    box,
    source: '',
    props,
    actions: viewActions(() => drawing.props, others),
    keep,
    slideFrom: (id, rect) => {
      drawing.dropped = rect && { id, rect }
    },
  }
  drawings.set(host, drawing)
  others.watch(() => {
    // Whatever stops it here also stops the one that started the view.
    if (box.isConnected) void draw(host, drawing, others, signal).catch(() => {})
  }, signal)
  signal.addEventListener('abort', () => unmount(box), { once: true })
  return drawing
}

async function draw(host: HTMLElement, drawing: Drawing, others: OtherNotes, signal: AbortSignal) {
  const turn = (drawing.turn = Symbol('turn'))
  const { box, source, props, actions, keep, slideFrom } = drawing
  const settings = readSettings(source)
  if (box.parentNode !== host) {
    const wait = document.createElement('span')
    wait.className = 'fr-wait'
    wait.textContent = 'Reading notes…'
    host.replaceChildren(wait)
  }
  const { columns, filters, sort, group, layout } = settings
  const tags = [...columns, ...filters.keys(), sort.replace(/^-/, ''), group].includes('tags')
  const { notes, missing } = await others.read(props, { ...settings, tags }, signal)
  if (drawing.turn !== turn) return
  const rows = selectRows(settings, notes)
  const show = () =>
    flushSync(() =>
      render(
        box,
        <DynamicView {...{ settings, notes, rows, missing, props, actions, keep, box, slideFrom }} />,
      ),
    )
  if (drawing.layout === layout && box.parentNode === host) glide(box, show, drawing.dropped)
  else show()
  drawing.dropped = undefined
  drawing.layout = layout
  if (box.parentNode !== host) host.replaceChildren(box)
}

/** Draws a view, in place of the one that the element shows. */
export async function renderView(
  host: HTMLElement,
  source: string,
  props: ViewProps,
  signal: AbortSignal,
  others = new OtherNotes(),
  keep?: KeepSettings,
) {
  const drawing = drawings.get(host) ?? start(host, props, others, signal, keep)
  Object.assign(drawing, { source, props })
  await draw(host, drawing, others, signal)
}
