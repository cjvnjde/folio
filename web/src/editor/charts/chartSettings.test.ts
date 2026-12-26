import { describe, expect, it } from 'vitest'
import { changeChart, openChart, readChart, type ChartSettings } from './chartSettings'
import { applyChanges } from '../text/textChanges'

const change = (text: string, wanted: Partial<ChartSettings>) => applyChanges(text, changeChart(text, wanted))

describe('readChart', () => {
  it('needs one setting only', () => {
    expect(readChart('type: line')).toEqual({
      type: 'line',
      table: '',
      labels: '',
      values: [],
      combine: 'sum',
      stacked: false,
    })
  })

  it('takes one column without brackets, and numbers as names', () => {
    expect(readChart('values: Food')).toMatchObject({ type: 'column', values: ['Food'] })
    expect(readChart('labels: 2026\nvalues: [2027, 2027, 2028]\ntable: 2')).toMatchObject({
      labels: '2026',
      values: ['2027', '2028'],
      table: '2',
    })
  })

  it('says what to correct', () => {
    expect(() => readChart('type: pie')).toThrow('“type” is column, bar, line, area or donut.')
    expect(() => readChart('kind: bar')).toThrow('“kind” is not a setting. Use type, table,')
    expect(() => readChart('stacked: yes please')).toThrow('“stacked” is true or false.')
    expect(() => readChart('table: 0')).toThrow('“table” is the number of a table')
    expect(() => readChart('values: [[a]]')).toThrow('“values” is a list')
    expect(() => readChart('bar')).toThrow('such as “type: column”')
    expect(() => readChart('type: [bar')).toThrow('Line 1 is not valid YAML')
  })
})

describe('changeChart', () => {
  it('touches only the setting that changes', () => {
    const text = 'type: bar # sideways\nlabels: "Month"\nvalues: [Food, "Travel"] # both'
    expect(change(text, { type: 'line' })).toBe(text.replace('bar', 'line'))
    expect(change(text, { values: ['Travel', 'Fun: all'] })).toBe(
      'type: bar # sideways\nlabels: "Month"\nvalues: ["Travel", "Fun: all"] # both',
    )
    expect(change(text, {})).toBe(text)
  })

  it('leaves out what a chart does anyway', () => {
    const on = change('type: bar', { stacked: true, combine: 'average' })
    expect(on).toBe('type: bar\ncombine: average\nstacked: true')
    expect(change(on, { stacked: false, combine: 'sum' })).toBe('type: bar')
  })

  it('keeps line endings, and gives up on YAML that it can’t follow', () => {
    expect(change('type: bar\r\nstacked: true', { labels: 'Day' })).toBe(
      'type: bar\r\nstacked: true\r\nlabels: Day',
    )
    expect(() => changeChart('{type: bar}', { type: 'line' })).toThrow('only be changed in its source')
    expect(openChart('{type: bar}')).toMatchObject({ settings: null, message: /source/ })
    expect(openChart('type: bar').settings?.type).toBe('bar')
    expect(openChart('type: pie')).toEqual({ settings: null, message: '' })
  })
})
