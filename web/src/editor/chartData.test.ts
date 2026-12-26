import { describe, expect, it } from 'vitest'
import { chartData, choose, columnsOf, readNumbers, slicesOf, type TableCells } from './chartData'
import { readChart } from './chartSettings'

const table = (text: string): TableCells => {
  const [headers, ...rows] = text.split('\n').map((line) => line.split('|').map((cell) => cell.trim()))
  return { headers, rows }
}
const data = (yaml: string, text: string) => chartData(readChart(yaml), table(text))
const values = (...texts: string[]) => readNumbers(texts)?.values

describe('readNumbers', () => {
  it('reads numbers with a unit, a currency or a size', () => {
    expect(values('4', '-3.5', '+2', '−1', '.5')).toEqual([4, -3.5, 2, -1, 0.5])
    expect(readNumbers(['€40', '-€7.50', '€1,200'])).toEqual({
      values: [40, -7.5, 1200],
      before: '€',
      after: '',
      digits: 1,
    })
    expect(readNumbers(['12 km', '7 km'])).toMatchObject({ values: [12, 7], after: ' km' })
    expect(values('CHF 20', '40 EUR', '20%', '5 km/h', '18 °C')).toEqual([20, 40, 20, 5, 18])
    expect(values('12k', '1.5M', '2bn', '5 m')).toEqual([12000, 1500000, 2000000000, 5])
    expect(readNumbers(['3 hours', '1 hour'])).toMatchObject({ values: [3, 1], after: '' })
  })

  it('takes no letter of a unit for a size', () => {
    expect(readNumbers(['12km', '7.5km'])).toMatchObject({ values: [12, 7.5], after: 'km' })
    expect(readNumbers(['50kr', '', '1200kr'])).toMatchObject({ values: [50, null, 1200], after: 'kr' })
    expect(readNumbers(['5Monate', '12Monate'])).toMatchObject({ values: [5, 12], after: 'Monate' })
    // Where the sizes differ, they count.
    expect(readNumbers(['900kB', '1.2MB'])).toMatchObject({ values: [900000, 1200000], after: 'B' })
    expect(readNumbers(['1.5M €', '2M €'])).toMatchObject({ values: [1500000, 2000000], after: ' €' })
  })

  it('finds out how a column writes its decimals', () => {
    expect(values('1,200', '3,400,000')).toEqual([1200, 3400000])
    expect(values('1.200,50', '1.200', '3')).toEqual([1200.5, 1200, 3])
    expect(values('1,5', '1,200')).toEqual([1.5, 1.2])
    expect(values('1.5', '1.200')).toEqual([1.5, 1.2])
    expect(values('0,125')).toEqual([0.125])
    expect(values('1.200.000', '1.500')).toEqual([1200000, 1500])
    expect(values('1 200', '1 200 000', "1'500", '1\u202f000')).toEqual([1200, 1200000, 1500, 1000])
    expect(values('2.5', '3,5')).toEqual([2.5, 3.5])
  })

  it('keeps numbers that are very small', () => {
    const small = '|Dose\nA|0.00000015\nB|0.0000003'
    const { series } = data('type: bar', small)
    expect(series[0].values).toEqual([1.5e-7, 3e-7])
    expect(series[0].format(1.5e-7)).toBe((1.5e-7).toLocaleString(undefined, { maximumFractionDigits: 8 }))
    expect(readNumbers(['0.8466666666666667', '12'])?.digits).toBe(6)
    expect(readNumbers(['1.1k', '2k', '2.25k'])?.digits).toBe(0)
  })

  it('takes nothing else for a number', () => {
    for (const text of ['2027-07-01', '10:30', '3 of 5', '1/2', '3–5', '12 Main Street', 'Q1', 'Spring', ''])
      expect(values(text), text).toBeUndefined()
    // A few gaps and remarks don't matter.
    expect(values('4', '', 'none', '7')).toEqual([4, null, null, 7])
    expect(values('4', 'none', 'later')).toBeUndefined()
  })
})

const trails = 'Trail | Season | Distance (km) | Ascent\nLake | Spring | 4 | 80\nBirch | Autumn | 7 | 220'

describe('chartData', () => {
  it('uses the first column and the first one with numbers when nothing is chosen', () => {
    expect(data('type: column', trails)).toMatchObject({
      by: 'Trail',
      labels: ['Lake', 'Birch'],
      series: [{ name: 'Distance (km)', values: [4, 7] }],
    })
  })

  it('shows the chosen columns, in their order', () => {
    const { labels, series } = data('labels: Season\nvalues: [Ascent, Distance (km)]', trails)
    expect(labels).toEqual(['Spring', 'Autumn'])
    expect(series.map(({ name }) => name)).toEqual(['Ascent', 'Distance (km)'])
  })

  const spent = 'What | Amount\nFood | €0.10\nTravel | €30\nFood | €0.20\nFood | \n | '

  it('makes one of the rows with the same label', () => {
    expect(data('type: bar', spent)).toMatchObject({
      labels: ['Food', 'Travel'],
      series: [{ values: [0.3, 30] }],
    })
    expect(data('combine: average', spent).series[0].values).toEqual([0.15, 30])
    expect(data('combine: count', spent).series).toMatchObject([{ name: 'Count', values: [3, 1] }])
  })

  it('writes values with their unit', () => {
    const [{ format }] = data('type: bar', 'A | B\nx | €1,200.5\ny | €3').series
    expect([format(1200.5), format(-3)]).toEqual(['€1,200.5', '-€3'])
  })

  it('counts rows where there are no numbers', () => {
    expect(data('type: donut', 'Season\nSpring\nSummer\nSpring')).toMatchObject({
      labels: ['Spring', 'Summer'],
      series: [{ name: 'Count', values: [2, 1] }],
    })
  })

  it('reads the words of a cell without its Markdown', () => {
    const { labels, series } = data(
      'type: bar',
      '**Trail** | *km*\n[Lake](Lake.md) | **4**\n#hike A\\_B | `7`',
    )
    expect(labels).toEqual(['Lake', '#hike A_B'])
    expect(series).toMatchObject([{ name: 'km', values: [4, 7] }])
  })

  it('keeps gaps, and names columns and rows without a name', () => {
    const { by, labels, series } = data('type: line', ' | \nMay | 3\nJune | \n | 5')
    expect(by).toBe('Column 1')
    expect(labels).toEqual(['May', 'June', '–'])
    expect(series).toMatchObject([{ name: 'Column 2', values: [3, null, 5] }])
  })

  it('says what is wrong', () => {
    expect(() => data('labels: Month', trails)).toThrow('The table has no column “Month”.')
    expect(() => data('values: [Season]', trails)).toThrow('The column “Season” has no numbers.')
    expect(() => data('type: bar', 'A | B')).toThrow('nothing to show yet')
  })

  it('tells how many labels a long table has', () => {
    const rows = Array.from({ length: 700 }, (_, i) => `r${i} | ${i}`).join('\n')
    const { labels, count } = data('type: line', 'A | B\n' + rows)
    expect([labels.length, count]).toEqual([500, 700])
  })
})

describe('choose', () => {
  const choice = (yaml: string) =>
    choose(readChart(yaml), columnsOf(table(trails + '\nLake | Summer | 1 | 2')))
  it('tells whether labels repeat', () => {
    expect(choice('type: bar').repeats).toBe(true)
    expect(choice('labels: Season').repeats).toBe(false)
  })
  it('gives a donut one column', () => {
    const names = (type: string) =>
      choice(`type: ${type}\nvalues: [Ascent, Distance (km)]`).values.map(({ name }) => name)
    expect(names('donut')).toEqual(['Ascent'])
    expect(names('area')).toEqual(['Ascent', 'Distance (km)'])
  })
})

describe('slicesOf', () => {
  it('leaves out what is empty and joins many small slices', () => {
    const rows = [9, 1, 8, 7, 0, 6, 5, 4, 3, 2].map((value, i) => `r${i} | ${value}`).join('\n')
    expect(slicesOf(data('type: donut', 'A | B\n' + rows))).toEqual([
      ...[9, 8, 7, 6, 5, 4, 3].map((value, i) => ({ name: `r${[0, 2, 3, 5, 6, 7, 8][i]}`, value })),
      { name: 'Other', value: 3, isRest: true },
    ])
  })
  it('has no negative ones', () => {
    expect(() => slicesOf(data('type: donut', 'A | B\nx | -1\ny | 2'))).toThrow('negative')
  })
})
