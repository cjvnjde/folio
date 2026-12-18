import { describe, expect, it } from 'vitest'
import { dimensions } from './layout'

describe('visual proposals', () => {
  const measured = { width: 900, height: 480 }
  it('can adjust height and equalize columns in one operation', () => {
    expect(dimensions({ heightScale: 1.5, equalColumns: true }, measured, undefined, 3)).toEqual({
      width: 0,
      height: 720,
      columns: [300, 300, 300],
    })
  })
  it('preserves full width across height changes until an explicit width is chosen', () => {
    const full = { ...measured, fullWidth: true, from: 0, to: 10, kind: 'image' }
    expect(dimensions({ height: 320 }, measured, full).fullWidth).toBe(true)
    expect(dimensions({ width: 640 }, measured, full).fullWidth).toBeUndefined()
  })
  it('keeps existing column proportions when widening a table', () => {
    expect(
      dimensions(
        { width: 1200 },
        measured,
        { ...measured, columns: [300, 600], from: 0, to: 12, kind: 'table' },
        2,
      ).columns,
    ).toEqual([400, 800])
  })
  it('rejects invalid column counts, non-table columns and oversized requests', () => {
    expect(() => dimensions({ columnWidths: [100] }, measured, undefined, 2)).toThrow()
    expect(() => dimensions({ equalColumns: true }, measured)).toThrow()
    expect(() => dimensions({ height: 1e7 }, measured)).toThrow()
  })
})
