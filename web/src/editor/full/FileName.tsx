import type { Entry } from '../../api'
import { basename } from '../../vault/paths'

/** The name of the file in its toolbar. A narrow screen has no room for it. */
export function FileName({ entry: { path } }: { entry: Entry }) {
  const name = basename(path)
  return (
    <span className="full-name" title={name}>
      {name}
    </span>
  )
}
