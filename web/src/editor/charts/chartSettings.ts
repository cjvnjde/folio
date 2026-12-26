import { applyChanges, inOrder, type Change } from '../text/textChanges'
import { either, isPlain, readYaml, unusual, YamlEditing } from '../parts/yamlSettings'

// The settings of a chart are a few lines of YAML in the note. The toolbar of the chart
// changes them there.

export const chartTypes = ['column', 'bar', 'line', 'area', 'donut'] as const
export type ChartType = (typeof chartTypes)[number]

/** What becomes of the rows of a table that have the same label. */
export const combinations = ['sum', 'average', 'count'] as const
export type Combination = (typeof combinations)[number]

export interface ChartSettings {
  type: ChartType
  /** The table with this number in the note, or with this name. Without one it is the table above. */
  table: string
  /** The column that names the bars, points or slices, or nothing for the first one. */
  labels: string
  /** The columns with the numbers, or none for the first one that has some. */
  values: string[]
  combine: Combination
  stacked: boolean
}

const names = ['type', 'table', 'labels', 'values', 'combine', 'stacked']
export const MOST_VALUES = 8

/** Reads the YAML of a chart. The error of one that can't be drawn says what to correct. */
export function readChart(text: string): ChartSettings {
  const found = readYaml(text, names, 'type: column')
  const oneOf = <Name extends string>(key: string, all: readonly Name[]) => {
    const written: unknown = found.get(key) ?? all[0]
    const one = all.find((name) => name === written)
    if (!one) throw new Error(`“${key}” is ${either(all)}.`)
    return one
  }
  const table: unknown = found.get('table') ?? ''
  if (!/^(?:|[1-9]\d{0,5}|[a-zA-Z][\w-]{0,63})$/.test(String(table)))
    throw new Error('“table” is the number of a table in this note, such as 1, or its name.')
  const labels: unknown = found.get('labels') ?? ''
  if (!isPlain(labels)) throw new Error('“labels” is the name of one column, such as Month.')
  // One column needs no brackets.
  const written: unknown = found.get('values') ?? []
  const values: unknown[] = Array.isArray(written) ? written : [written]
  if (values.length > MOST_VALUES || !values.every((name) => isPlain(name) && name !== ''))
    throw new Error(`“values” is a list of up to ${MOST_VALUES} columns, such as [Food, Travel].`)
  const stacked: unknown = found.get('stacked') ?? false
  if (typeof stacked !== 'boolean') throw new Error('“stacked” is true or false.')
  return {
    type: oneOf('type', chartTypes),
    table: String(table),
    labels: String(labels),
    values: [...new Set(values.map(String))],
    combine: oneOf('combine', combinations),
    stacked,
  }
}

/**
 * The changes that give the YAML of a chart these settings and touch nothing else in it.
 * Throws when it is written in a way that this can't follow.
 */
export function changeChart(text: string, wanted: Partial<ChartSettings>): Change[] {
  const before = readChart(text)
  const after = { ...before, ...wanted }
  const editing = new YamlEditing(text)
  if (after.type !== before.type) editing.set('type', after.type)
  if (after.labels !== before.labels) editing.set('labels', after.labels)
  if (after.values.join('\n') !== before.values.join('\n')) editing.list('values', after.values)
  for (const [key, usual] of [
    ['combine', 'sum'],
    ['stacked', false],
  ] as const) {
    if (after[key] === before[key]) continue
    if (after[key] === usual) editing.remove(key, '')
    else editing.set(key, after[key])
  }
  const changes = editing.changes.sort(inOrder)
  if (JSON.stringify(readChart(applyChanges(text, changes))) !== JSON.stringify(after)) throw unusual()
  return changes
}

/** What the toolbar of a chart shows. It has no settings when it can't change them. */
export function openChart(text: string): { settings: ChartSettings | null; message: string } {
  let settings: ChartSettings
  try {
    settings = readChart(text)
  } catch {
    // The chart says it itself.
    return { settings: null, message: '' }
  }
  try {
    new YamlEditing(text)
    return { settings, message: '' }
  } catch (error) {
    return { settings: null, message: (error as Error).message }
  }
}
