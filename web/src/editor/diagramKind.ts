// The first word of a diagram's code, which says what kind it is.
const kindOf = (source: string) => /^\s*(?:---[^]*?\n---\s*)?(?:%%[^\n]*\n\s*)*([\w-]+)/.exec(source)?.[1]

export function isFlowchart(source: string) {
  const kind = kindOf(source)
  return kind === 'flowchart' || kind === 'graph'
}
export const isSequence = (source: string) => kindOf(source) === 'sequenceDiagram'
/** Whether a diagram can be edited as a picture. */
export const hasEditor = (source: string) => isFlowchart(source) || isSequence(source)
