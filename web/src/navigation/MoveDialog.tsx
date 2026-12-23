import { useState } from 'react'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { Select } from '../ui/Select'
import { basename, dirname, join } from '../vault/paths'
import { invalidParent, pathError, type Tree } from './tree'

/** Asks for the folder an entry moves to. */
export function MoveDialog({
  entry,
  tree,
  vault,
  close,
  onMoved,
}: {
  entry: Entry
  tree: Tree
  vault: Vault
  close: () => void
  onMoved: (path: string) => void
}) {
  const [folder, setFolder] = useState(dirname(entry.path))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const file = basename(entry.path)
  const path = join(folder, file)
  const stale = tree.byId.get(entry.id)?.path !== entry.path

  async function submit() {
    if (busy) return
    const problem = pathError(tree, folder, file, entry)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    try {
      await vault.move(entry.id, path)
      onMoved(path)
      close()
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Move to"
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <p className="fn-path">{entry.path}</p>
        <label>
          Folder
          <Select
            data-focus
            value={folder}
            options={[
              { value: '', label: 'Vault root' },
              ...tree.folders.filter((item) => !invalidParent(entry, item.path)).map((item) => item.path),
            ]}
            onChange={(path) => {
              setFolder(path)
              setError('')
            }}
          />
        </label>
        {(stale || error) && (
          <p role="alert">{stale ? 'This item moved or was deleted. Reopen it to continue.' : error}</p>
        )}
        <footer>
          <button className="primary" type="submit" disabled={busy || stale || path === entry.path}>
            Move
          </button>
        </footer>
      </form>
    </Modal>
  )
}
