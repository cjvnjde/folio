import type { EChartsOption } from 'echarts'
import { mostDigits, slicesOf, type ChartData, type Series, type Slice } from './chartData'
import type { ChartSettings } from './chartSettings'

// What ECharts draws for a chart. The colors are the ones of the theme, so that a chart
// changes with it without being drawn anew.

/** The colors of the columns of a table, in their order. They are told apart in this order only. */
export const colorOf = (i: number) => `var(--chart-${(i % 8) + 1})`

/** All small slices together have no color of their own. */
const sliceColor = ({ isRest }: Slice, i: number) => (isRest ? 'var(--chart-rest)' : colorOf(i))

/** What the colors mean, for the row above the chart. */
export function legendOf({ type }: ChartSettings, data: ChartData, width: number) {
  if (type !== 'donut')
    return data.series.map(({ name }, i) => ({ name, color: data.series.length > 1 ? colorOf(i) : '' }))
  // Beside the ring the names have no room on a phone.
  if (!isNarrow(width)) return []
  return slicesOf(data).map((slice, i) => ({ name: slice.name, color: sliceColor(slice, i) }))
}

const isNarrow = (width: number) => width < 420

interface Page {
  width: number
  font: string
  still: boolean
}

type SeriesOption = Extract<NonNullable<EChartsOption['series']>, unknown[]>[number]
type XAxis = Extract<NonNullable<EChartsOption['xAxis']>, unknown[]>[number]
type YAxis = Extract<NonNullable<EChartsOption['yAxis']>, unknown[]>[number]

const muted = 'var(--muted)'
const line = 'var(--line)'

/** Whether each bar can have its number beside it. Then nobody has to read it off an axis. */
const isLabeled = ({ type }: ChartSettings, { labels, series }: ChartData) =>
  (type === 'column' || type === 'bar') && series.length === 1 && labels.length <= 12

/** The height that a chart has by itself. Bars need more room for more rows. */
export function heightOf({ type, stacked }: ChartSettings, { labels, series }: ChartData) {
  if (type !== 'bar') return 300
  const thick = stacked || series.length === 1 ? 38 : 14 + 20 * series.length
  return Math.min(1200, labels.length * thick + (series.length === 1 && labels.length <= 12 ? 8 : 34))
}

// The point under the mouse with the values that it has, as elements and not as HTML.
function tip(title: string, rows: { color: string; name: string; value: string }[]) {
  const box = document.createElement('div')
  box.className = 'chart-tip'
  const head = document.createElement('strong')
  head.textContent = title
  box.append(head)
  for (const { color, name, value } of rows) {
    const mark = document.createElement('i')
    mark.style.background = color
    const label = document.createElement('span')
    label.textContent = name
    const number = document.createElement('b')
    number.textContent = value
    box.append(mark, label, number)
  }
  return box
}

const tooltip = {
  confine: true,
  backgroundColor: 'var(--raised)',
  borderColor: line,
  borderWidth: 1,
  padding: 0,
  transitionDuration: 0.1,
  extraCssText: 'box-shadow: var(--shadow); border-radius: var(--corner-m); z-index: 3',
}

const base = ({ font, still }: Page): EChartsOption => ({
  animation: !still,
  animationDuration: 360,
  animationDurationUpdate: 260,
  animationEasing: 'cubicOut',
  animationEasingUpdate: 'cubicOut',
  textStyle: { fontFamily: font, fontSize: 13, color: muted },
})

const percent = (part: number) =>
  new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: part < 0.1 ? 1 : 0 }).format(
    part,
  )

function donut(data: ChartData, page: Page): EChartsOption {
  const slices = slicesOf(data)
  const [{ name, format }] = data.series
  const colors = slices.map(sliceColor)
  const total = slices.reduce((sum, { value }) => sum + value, 0)
  const narrow = isNarrow(page.width)
  return {
    ...base(page),
    tooltip: {
      ...tooltip,
      trigger: 'item',
      formatter: (point) => {
        const { dataIndex } = Array.isArray(point) ? point[0] : point
        const slice = slices[dataIndex]
        return tip(slice.name, [
          {
            color: colors[dataIndex],
            name,
            value: `${format(slice.value)} · ${percent(slice.value / total)}`,
          },
        ])
      },
    },
    grid: [],
    xAxis: [],
    yAxis: [],
    series: [
      {
        id: 'values',
        type: 'pie',
        radius: narrow ? ['49%', '73%'] : ['54%', '80%'],
        padAngle: 1.5,
        itemStyle: { borderRadius: 4 },
        emphasis: { scaleSize: 4 },
        universalTransition: true,
        label: {
          color: 'var(--fg)',
          fontSize: 13,
          lineHeight: 18,
          bleedMargin: 0,
          formatter: ({ dataIndex }) =>
            (narrow ? '' : slices[dataIndex].name + '\n') +
            `{part|${percent(slices[dataIndex].value / total)}}`,
          rich: { part: { color: muted, fontSize: 13, lineHeight: 18 } },
        },
        labelLine: { length: narrow ? 5 : 10, length2: narrow ? 3 : 8, lineStyle: { color: line } },
        data: slices.map(({ name, value }, i) => {
          const itemStyle = { color: colors[i] }
          return { name, value, itemStyle, emphasis: { itemStyle } }
        }),
      },
    ],
  }
}

// The unit goes to the axis if it is short and all columns have it.
function unitOf(series: Series[]) {
  const [{ before, after }] = series
  const same = series.every((one) => one.before === before && one.after === after)
  return same && before.length + after.length <= 3 ? { before, after } : { before: '', after: '' }
}

/** What to draw for the data in this much room. */
export function chartOption(settings: ChartSettings, data: ChartData, page: Page): EChartsOption {
  const { type, stacked } = settings
  if (type === 'donut') return donut(data, page)
  const { labels, series } = data
  const isLine = type === 'line' || type === 'area'
  const isStack = stacked && type !== 'line' && series.length > 1
  const labeled = isLabeled(settings, data)
  const { before, after } = unitOf(series)
  // The axis writes out numbers of up to four digits.
  const most = Math.max(
    ...labels.map((_, at) => {
      const all = series.map(({ values }) => Math.abs(values[at] ?? 0))
      return isStack ? all.reduce((sum, value) => sum + value, 0) : Math.max(...all)
    }),
  )
  const tick = new Intl.NumberFormat(undefined, {
    notation: most < 10_000 ? 'standard' : 'compact',
    maximumFractionDigits: most < 1 ? mostDigits(most) : 2,
  })
  const slot = (page.width - 60) / labels.length

  const valueAxis: XAxis & YAxis = {
    type: 'value',
    splitNumber: 4,
    // A line shows how something changes, also far away from zero. The length of a bar has
    // to begin there.
    scale: type === 'line',
    axisLabel: {
      show: !labeled,
      color: muted,
      hideOverlap: true,
      formatter: (value: number) => (value < 0 ? '-' : '') + before + tick.format(Math.abs(value)) + after,
    },
    splitLine: { show: !labeled, lineStyle: { color: line } },
  }
  const labelAxis: XAxis & YAxis = {
    type: 'category',
    data: labels,
    inverse: type === 'bar',
    axisTick: { show: false },
    axisLine: { show: type !== 'bar', lineStyle: { color: line } },
    axisLabel:
      type === 'bar'
        ? { color: 'var(--fg)', width: Math.max(70, page.width * 0.3), overflow: 'truncate' }
        : slot >= 48
          ? { color: muted, interval: 0, width: slot - 8, overflow: 'break', lineHeight: 17 }
          : { color: muted, hideOverlap: true },
  }

  // Of a stack only the last bar is round, on the side that is away from zero.
  const last = labels.map((_, i) => series.findLastIndex(({ values }) => (values[i] ?? 0) !== 0))
  const round = (value: number) =>
    type === 'bar' ? (value < 0 ? [4, 0, 0, 4] : [0, 4, 4, 0]) : value < 0 ? [0, 0, 4, 4] : [4, 4, 0, 0]

  const drawn = series.map(({ name, values, format }, i): SeriesOption => {
    const color = colorOf(i)
    const common = {
      id: series.length === 1 ? 'values' : name,
      name,
      color,
      stack: isStack ? 'all' : undefined,
      emphasis: { disabled: true },
      universalTransition: true,
    }
    if (isLine)
      return {
        ...common,
        type: 'line',
        symbol: 'circle',
        symbolSize: 7,
        showSymbol: labels.length <= 40,
        lineStyle: { width: 2, color, cap: 'round', join: 'round' },
        itemStyle: { color, borderColor: 'var(--bg)', borderWidth: 1 },
        areaStyle: type === 'area' ? { color, opacity: isStack ? 0.28 : 0.14 } : undefined,
        data: values,
      }
    return {
      ...common,
      type: 'bar',
      barMaxWidth: type === 'bar' ? 22 : series.length === 1 || isStack ? 44 : 30,
      barGap: '8%',
      barCategoryGap: '34%',
      itemStyle: { color, borderColor: 'var(--bg)', borderWidth: isStack ? 1 : 0 },
      label: {
        show: labeled,
        position: type === 'bar' ? 'right' : 'top',
        color: 'var(--fg)',
        fontSize: 13,
        formatter: ({ dataIndex }) => (values[dataIndex] === null ? '' : format(values[dataIndex])),
      },
      data: values.map((value, at) => ({
        value: value ?? '-',
        itemStyle: { borderRadius: value !== null && (!isStack || last[at] === i) ? round(value) : 0 },
        label: value !== null && value < 0 ? { position: type === 'bar' ? 'left' : 'bottom' } : undefined,
      })),
    }
  })

  return {
    ...base(page),
    tooltip: {
      ...tooltip,
      trigger: 'axis',
      axisPointer: isLine
        ? { type: 'line', lineStyle: { color: muted, type: 'solid', width: 1, opacity: 0.6 }, z: 0 }
        : { type: 'shadow', shadowStyle: { color: 'var(--hover)', opacity: 0.7 }, z: 0 },
      formatter: (points) => {
        const { dataIndex } = Array.isArray(points) ? points[0] : points
        const rows = series.map(({ name, values, format }, i) => {
          const value = values[dataIndex]
          return { color: colorOf(i), name, value: value === null ? '–' : format(value) }
        })
        return tip(labels[dataIndex], rows)
      },
    },
    grid: [
      {
        left: 2,
        right: type === 'bar' && labeled ? 56 : 10,
        top: labeled && type === 'column' ? 24 : 10,
        bottom: 2,
        outerBoundsMode: 'same',
        outerBoundsContain: 'axisLabel',
      },
    ],
    xAxis: [type === 'bar' ? valueAxis : labelAxis],
    yAxis: [type === 'bar' ? labelAxis : valueAxis],
    series: drawn,
  }
}
