import { useEffect, useMemo, useState } from 'react'
import { ChartArea, ChartBar, ChartColumn, ChartLine, ChartPie, Layers } from 'lucide-react'
import { choose, columnsOf, TOO_LARGE, type ChartTable, type Column } from './chartData'
import { MOST_VALUES, openChart, type ChartSettings, type Combination } from './chartSettings'
import type { FollowTable } from './drawChart'
import { Kinds, SettingsTools, ToolMenu, type ToolActions } from '../parts/SettingsTools'
import { Segments } from '../../ui/Segments'
import { Items } from '../parts/ViewMenu'

interface Props {
  /** The YAML of the chart. */
  source: string
  /** Whether it shows above the chart. */
  markdown: boolean
  follow: FollowTable
  actions: ToolActions<ChartSettings>
}

const types = [
  ['column', 'Columns', ChartColumn],
  ['bar', 'Bars', ChartBar],
  ['line', 'Line', ChartLine],
  ['area', 'Area', ChartArea],
  ['donut', 'Donut', ChartPie],
] as const

const combinations: [Combination, string][] = [
  ['sum', 'Sum'],
  ['average', 'Average'],
  ['count', 'Count'],
]

/** The toolbar of the open chart. */
export function ChartTools({ source, markdown, follow, actions }: Props) {
  const { settings, message } = useMemo(() => openChart(source), [source])
  // The buttons stay as they were while there is a mistake in the Markdown.
  const [last, setLast] = useState(settings)
  if (settings && settings !== last) setLast(settings)
  const table = useTable(last?.table ?? '', follow)
  const columns = table && table !== 'large' ? columnsOf(table) : []
  const missing = <p>{table === 'large' ? TOO_LARGE : 'This note has no table yet.'}</p>
  const { change } = actions
  const chosen = last && columns.length > 0 ? chosenIn(last, columns) : undefined
  const stacks = !!chosen && chosen.values.length > 1 && /^(?:column|bar|area)$/.test(last?.type ?? '')
  return (
    <SettingsTools
      label="Chart tools"
      markdown={markdown}
      fixed={!settings}
      message={message}
      actions={actions}
    >
      <Kinds options={types} value={last?.type} onChoose={(type) => change({ type })} />
      <ToolMenu name="Labels">
        {chosen ? (
          <Items
            label="Labels"
            items={columns.map(({ name }) => ({ value: name, label: name }))}
            chosen={(name) => name === chosen.labels}
            onPick={(labels) => change({ labels })}
          />
        ) : (
          missing
        )}
      </ToolMenu>
      <ToolMenu name="Values">
        {chosen ? <Values settings={last!} chosen={chosen} columns={columns} change={change} /> : missing}
      </ToolMenu>
      {stacks && (
        <button
          type="button"
          title="Stacked"
          aria-label="Stacked"
          aria-pressed={last!.stacked}
          disabled={!settings}
          onClick={() => change({ stacked: !last!.stacked })}
        >
          <Layers />
        </button>
      )}
    </SettingsTools>
  )
}

interface Chosen {
  labels: string
  values: string[]
  combine: Combination
  repeats: boolean
}

// What the chart shows. If that is an error, the menus have what is written.
function chosenIn(settings: ChartSettings, columns: Column[]): Chosen {
  try {
    const { labels, values, combine, repeats } = choose(settings, columns)
    return { labels: labels.name, values: values.map(({ name }) => name), combine, repeats }
  } catch {
    return { ...settings, repeats: false }
  }
}

/** The columns with numbers, and what becomes of rows with the same label. */
function Values({
  settings,
  chosen: { values, combine, repeats },
  columns,
  change,
}: {
  settings: ChartSettings
  chosen: Chosen
  columns: Column[]
  change: (wanted: Partial<ChartSettings>) => void
}) {
  const names = columns.filter(({ numbers }) => numbers).map(({ name }) => name)
  // One that is written but gone can still be taken away.
  const all = [...names, ...values.filter((name) => !names.includes(name))]
  if (!all.length) return <p>No column has numbers, so the chart counts the rows.</p>
  const single = settings.type === 'donut'
  function pick(name: string) {
    if (single) return change({ values: [name] })
    const next = values.includes(name) ? values.filter((one) => one !== name) : [...values, name]
    // The colors follow the order of the table.
    if (next.length && next.length <= MOST_VALUES) change({ values: all.filter((one) => next.includes(one)) })
  }
  return (
    <>
      {(repeats || settings.combine !== 'sum') && (
        <>
          <Segments
            label="Rows with the same label"
            value={combine}
            options={combinations}
            onChange={(combine) => change({ combine })}
          />
          {combine !== 'count' && <hr />}
        </>
      )}
      {combine !== 'count' && (
        <Items
          label="Values"
          items={all.map((name) => ({ value: name, label: name }))}
          chosen={(name) => values.includes(name)}
          multiple={!single}
          onPick={pick}
        />
      )}
    </>
  )
}

/** The table that the chart is of. */
function useTable(chosen: string, follow: FollowTable) {
  const [table, setTable] = useState<ChartTable>(null)
  useEffect(() => {
    const controller = new AbortController()
    follow(() => chosen, setTable, controller.signal)
    return () => controller.abort()
  }, [chosen, follow])
  return table
}
