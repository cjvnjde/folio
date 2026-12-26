import { ParseContext } from '@codemirror/language'

// For all tests: CodeMirror parses a note for a few milliseconds and leaves the
// rest for later. What it gets done would depend on how busy the machine is, so
// here it always finishes the part it was asked for.
type Work = (until: number | (() => boolean), upto?: number) => boolean
const context = ParseContext.prototype as unknown as { work: Work }
const { work } = context
context.work = function (until, upto) {
  return work.call(this, typeof until === 'number' ? Infinity : until, upto)
}
