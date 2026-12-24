// What we use of it. The types that others publish bring those of Node.js into the whole app.
declare module 'papaparse' {
  interface Options<Row> {
    delimiter?: string
    newline?: string
    preview?: number
    skipEmptyLines?: boolean
    fastMode?: boolean
    /** Gets each row, and where the next one begins. */
    step?: (row: { data: Row; meta: { cursor: number } }) => void
  }
  const Papa: {
    parse<Row>(text: string, options: Options<Row>): { meta: { delimiter: string } }
    unparse(rows: string[][], options: { delimiter: string; quotes: boolean }): string
  }
  export default Papa
}
