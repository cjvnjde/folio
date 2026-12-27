import { describe, expect, it } from 'vitest'
import cases from './blockMarks.cases.json'
import { blockMarks } from './blockMarks'

// The server has to mark and find the same blocks, see internal/links/marks_test.go.
describe('the marks of blocks', () => {
  it.each(cases)('$name', ({ text, blocks }) => {
    const marks = blockMarks(text)
    for (const { from, to, ...mark } of blocks) {
      expect(marks.at({ from, to })).toEqual(mark)
      expect(marks.find(mark)?.from).toBe(from)
    }
  })
})
