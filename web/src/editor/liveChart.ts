import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import sample from './live-chart.md?raw'

function unusedName(state: EditorState) {
  const names = new Set(state.doc.toString().match(/\bmetrics(?:-\d+)?\b/g))
  let name = 'metrics'
  for (let i = 2; names.has(name); i++) name = 'metrics-' + i
  return name
}

export function sampleChart(state: EditorState) {
  return sample.trim().replaceAll('metrics', unusedName(state))
}

export function tableAt(state: EditorState, from: number) {
  let node = syntaxTree(state).resolve(from, 1)
  while (node.parent && node.parent.name !== 'Document') node = node.parent
  if (node.name === 'Table' && node.from === from) return node
}

export function chartChanges(state: EditorState, from: number) {
  const table = tableAt(state, from)
  if (!table) return
  const name = unusedName(state)
  const widgets = sample.slice(sample.indexOf('```html-embed')).trim().replaceAll('metrics', name)
  return {
    changes: { from: table.to, insert: '\n\n' + widgets + '\n' },
    selection: { anchor: table.to + 1 },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
  }
}

export function chartTable(view: EditorView, from: number) {
  const changes = chartChanges(view.state, from)
  if (changes) view.dispatch(changes)
}
