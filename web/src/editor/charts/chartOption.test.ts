import { describe, expect, it } from 'vitest'
import { chartData } from './chartData'
import { chartOption, legendOf } from './chartOption'
import { readChart } from './chartSettings'

const page = { width: 640, font: 'sans-serif', still: true }
function draw(yaml: string, rows: string[][], width = 640) {
  const settings = readChart(yaml)
  const data = chartData(settings, { headers: ['Month', 'Food', 'Travel'], rows })
  const option = chartOption(settings, data, { ...page, width })
  const [axis] = option.yAxis as { axisLabel: { show: boolean; formatter: (value: number) => string } }[]
  return {
    series: option.series as { data: { value: unknown; itemStyle: { borderRadius: unknown } }[] }[],
    axis: axis?.axisLabel,
    legend: legendOf(settings, data, width),
  }
}
const months = [
  ['May', '€900', '€300'],
  ['June', '-€1,400', '€200'],
]

describe('chartOption', () => {
  it('has an axis only where the numbers are not on the bars', () => {
    expect(draw('type: column', months).axis.show).toBe(false)
    expect(draw('values: [Food, Travel]', months).axis.show).toBe(true)
    expect(draw('type: line', months).axis.show).toBe(true)
  })

  it('writes out small numbers on the axis, with the unit', () => {
    expect(draw('type: line', months).axis.formatter(-1500)).toBe('-€1,500')
    expect(draw('type: line', [['May', '40,000 km', '']]).axis.formatter(20000)).toBe('20K km')
    expect(draw('type: line', [['May', '0.004', '']]).axis.formatter(0.0025)).toBe('0.0025')
    expect(draw('type: line', [['May', '0.0000004', '']]).axis.formatter(2e-7)).toBe('0.0000002')
  })

  it('makes only the outer end of a bar round, also in a stack', () => {
    const radius = (yaml: string) =>
      draw(yaml, months).series.map(({ data }) => data.map(({ itemStyle }) => itemStyle.borderRadius))
    expect(radius('type: column')).toEqual([
      [
        [4, 4, 0, 0],
        [0, 0, 4, 4],
      ],
    ])
    expect(radius('stacked: true\nvalues: [Food, Travel]')[0][0]).toBe(0)
    expect(radius('stacked: true\nvalues: [Food, Travel]')[1][0]).toEqual([4, 4, 0, 0])
  })

  it('names the slices above a donut where they have no room beside it', () => {
    const rows = months.slice(0, 1)
    expect(draw('type: donut', rows).legend).toEqual([])
    expect(draw('type: donut', rows, 330).legend).toEqual([{ name: 'May', color: 'var(--chart-1)' }])
    expect(draw('type: line', rows).legend).toEqual([{ name: 'Food', color: '' }])
  })
})
