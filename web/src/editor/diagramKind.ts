/** Whether the code of a diagram is a flowchart, which can be edited as a picture. */
export function isFlowchart(source: string) {
  const [, kind] = /^\s*(?:---[^]*?\n---\s*)?(?:%%[^\n]*\n\s*)*([\w-]+)/.exec(source) ?? []
  return kind === 'flowchart' || kind === 'graph'
}
