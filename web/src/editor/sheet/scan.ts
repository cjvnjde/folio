import type { CellStyle, CellText, Model } from '@ironcalc/wasm'
import { lastColumn } from './range'

/** All cells that have something in them or a look of their own, column by column. */
export function* cellsIn(
  model: Model,
  sheet: number,
): Generator<{ row: number; column: number; text?: CellText; style: CellStyle }> {
  for (let column = 1; column <= lastColumn; column++) {
    const rows = model.getRowsWithData(sheet, column)
    for (let at = 0; at < rows.length;) {
      // Small gaps are read along. That is faster than to ask again.
      let end = at
      while (end + 1 < rows.length && rows[end + 1] - rows[end] < 8) end++
      const top = rows[at]
      const { styles, style_indices, texts } = model.getCellsBlock(sheet, top, column, 1, rows[end] - top + 1)
      const byRow = new Map(texts.map((text) => [text.row, text]))
      for (; at <= end; at++) {
        const row = rows[at]
        yield { row, column, text: byRow.get(row), style: styles[style_indices[row - top]].style }
      }
    }
  }
}
