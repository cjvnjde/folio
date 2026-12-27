import type { ECharts } from 'echarts/core'
import { LoadError } from '../../lib/lazyPart'
import { isStill } from '../../ui/motion'
import { showError } from '../parts/blockTools'
import {
  chartData,
  slicesOf,
  TOO_LARGE,
  type ChartData,
  type ChartTable,
  type Series,
  type Slice,
} from './chartData'
import { chartOption, heightOf, legendOf } from './chartOption'
import { readChart, type ChartSettings } from './chartSettings'
import './chart.css'

/** Tells what the table of a chart has, soon and then after each change, until the signal. */
export type FollowTable = (
  table: () => string,
  changed: (table: ChartTable) => void,
  signal: AbortSignal,
) => void

interface Drawing {
  box: HTMLElement
  /** What is in the chart: its only column, or the colors of all. */
  names: HTMLElement
  /** ECharts draws in here. */
  stage: HTMLElement
  /** The sum, in the middle of a donut. */
  total: HTMLElement
  more: HTMLElement
  source: string
  /** Nothing if there is none. It is not known before the first answer. */
  table?: ChartTable
  answered?: Promise<void>
  /** Missing until ECharts has loaded. */
  create?: (element: HTMLElement) => ECharts
  chart?: ECharts
  /** The point that the arrow keys are at. */
  at: number
  points: number
}
const drawings = new WeakMap<HTMLElement, Drawing>()

const names = { column: 'Column', bar: 'Bar', line: 'Line', area: 'Area', donut: 'Donut' }

/** What a chart shows, for someone who doesn't see it. */
export function describe({ type }: ChartSettings, { by, labels, series }: ChartData) {
  const values = labels
    .slice(0, 20)
    .map((label, i) => {
      const all = series.map(({ values, format }) => (values[i] === null ? '–' : format(values[i])))
      return `${label} ${all.join(', ')}`
    })
    .join('; ')
  const rest = labels.length > 20 ? `; and ${labels.length - 20} more` : ''
  return `${names[type]} chart of ${series.map(({ name }) => name).join(', ')} by ${by}. ${values}${rest}`
}

function make<Tag extends 'div' | 'small'>(tag: Tag, className: string) {
  const element = document.createElement(tag)
  element.className = className
  return element
}

function start(host: HTMLElement, signal: AbortSignal, follow?: FollowTable) {
  const drawing: Drawing = {
    box: make('div', 'chart-box'),
    names: make('div', 'chart-names'),
    stage: make('div', 'chart-stage'),
    total: make('div', 'chart-total'),
    more: make('small', 'chart-more'),
    source: '',
    at: -1,
    points: 0,
  }
  const { box, names, stage, total, more } = drawing
  const middle = make('div', 'chart-middle')
  middle.append(stage, total)
  box.append(names, middle, more)
  stage.role = 'img'
  stage.tabIndex = 0
  stage.addEventListener('keydown', (event) => walk(drawing, event))
  stage.addEventListener('blur', () => leave(drawing))
  drawings.set(host, drawing)
  // The words below the bars depend on the room that they have.
  const resized = new ResizeObserver(() => {
    const { chart } = drawing
    const { clientWidth: width, clientHeight: height } = stage
    if (!chart || !width || (width === chart.getWidth() && height === chart.getHeight())) return
    draw(host, drawing, true)
  })
  resized.observe(stage)
  signal.addEventListener(
    'abort',
    () => {
      resized.disconnect()
      drawing.chart?.dispose()
      drawing.chart = undefined
    },
    { once: true },
  )
  // Without a note around it there is no table.
  if (!follow) drawing.table = null
  else
    drawing.answered = new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true })
      follow(
        () => tableOf(drawing.source),
        (table) => {
          drawing.table = table
          resolve()
          if (!drawing.create) return
          try {
            draw(host, drawing)
          } catch (error) {
            showError(host, error)
          }
        },
        signal,
      )
    })
  return drawing
}

// The table that the settings name, also while there is a mistake in them.
function tableOf(source: string) {
  try {
    return readChart(source).table
  } catch {
    return ''
  }
}

function leave(drawing: Drawing) {
  drawing.at = -1
  drawing.chart?.dispatchAction({ type: 'hideTip' })
}

// The arrow keys go from one point to the next and show its values.
function walk(drawing: Drawing, event: KeyboardEvent) {
  const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
  if (event.key === 'Escape' && drawing.at >= 0) leave(drawing)
  else if (by && drawing.points && !event.metaKey && !event.ctrlKey && !event.altKey) {
    const { at, points } = drawing
    drawing.at = at < 0 ? (by > 0 ? 0 : points - 1) : (at + by + points) % points
    drawing.chart?.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: drawing.at })
  } else return
  event.preventDefault()
  event.stopPropagation()
}

function showNames({ names }: Drawing, legend: ReturnType<typeof legendOf>) {
  names.replaceChildren(
    ...legend.map(({ name, color }) => {
      const item = document.createElement('span')
      if (color) {
        const mark = document.createElement('i')
        mark.style.background = color
        item.append(mark)
      }
      item.append(name)
      return item
    }),
  )
}

function showTotal({ total }: Drawing, [{ name, format }]: Series[], slices?: Slice[]) {
  total.hidden = !slices
  if (!slices) return
  const sum = document.createElement('strong')
  sum.textContent = format(slices.reduce((sum, { value }) => sum + value, 0))
  const label = document.createElement('span')
  label.textContent = name
  total.replaceChildren(sum, label)
}

function draw(host: HTMLElement, drawing: Drawing, resized = false) {
  const { box, stage, more, table } = drawing
  const settings = readChart(drawing.source)
  if (!table)
    throw new Error(
      settings.table
        ? /^\d/.test(settings.table)
          ? `This note has no table number ${settings.table}.`
          : `This note has no table “${settings.table}”.`
        : 'Add a table to this note, and the chart shows its numbers.',
    )
  if (table === 'large') throw new Error(TOO_LARGE)
  const data = chartData(settings, table)
  const slices = settings.type === 'donut' ? slicesOf(data) : undefined
  showTotal(drawing, data.series, slices)
  drawing.points = slices?.length ?? data.labels.length
  more.hidden = data.count === data.labels.length
  more.textContent = `The first ${data.labels.length} of ${data.count.toLocaleString()}`
  stage.style.setProperty('--chart-height', `${heightOf(settings, data)}px`)
  stage.setAttribute('aria-label', describe(settings, data))
  if (box.parentNode !== host) host.replaceChildren(box)
  // The names can take some of a chosen height.
  showNames(drawing, legendOf(settings, data, stage.clientWidth))
  // It gets its height from what it shows, and moves only when that changes.
  const isNew = !drawing.chart
  const chart = (drawing.chart ??= drawing.create!(stage))
  const { clientWidth: width, clientHeight: height } = stage
  if (width) chart.resize({ width, height })
  const page = {
    width: chart.getWidth(),
    font: getComputedStyle(stage).fontFamily,
    still: isNew || resized || isStill(),
  }
  chart.setOption(chartOption(settings, data, page), { replaceMerge: ['series', 'grid', 'xAxis', 'yAxis'] })
}

/** Draws a chart of a table in the note, in place of the one that the element shows. */
export async function renderChart(
  host: HTMLElement,
  source: string,
  signal: AbortSignal,
  follow?: FollowTable,
) {
  const drawing = drawings.get(host) ?? start(host, signal, follow)
  drawing.source = source
  if (!drawing.create || drawing.table === undefined) {
    const [{ newChart }] = await Promise.all([
      import('./echarts').catch((error) => {
        throw new LoadError(error)
      }),
      drawing.answered,
    ])
    if (signal.aborted) return
    drawing.create = newChart
  }
  draw(host, drawing)
}
