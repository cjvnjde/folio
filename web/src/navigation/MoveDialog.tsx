import { useState } from 'react'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { Select } from '../ui/Select'
import { basename, dirname, join, withoutEnding } from '../vault/paths'
import { invalidParent, moveError, outermost, type Tree } from './tree'

/** Asks for the folder that one entry moves to, or all that are picked. */
export function MoveDialog({
  entries,
  tree,
  vault,
  close,
  onMoved,
}: {
  entries: Entry[]
  tree: Tree
  vault: Vault
  close: () => void
  onMoved: (path: string) => void
}) {
  const moving = outermost(entries)
  const [folder, setFolder] = useState(dirname(moving[0].path))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const stale = !busy && moving.some(({ id, path }) => tree.byId.get(id)?.path !== path)

  async function submit() {
    if (busy) return
    const problem = moveError(tree, folder, moving)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    try {
      const target = (entry: Entry) => join(folder, basename(entry.path))
      for (const entry of moving) await vault.move(entry.id, target(entry))
      onMoved(target(moving[0]))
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
        <p className="fn-path">
          {moving.length > 1 ? `${moving.length} items` : withoutEnding(moving[0].path)}
        </p>
        <label>
          Folder
          <Select
            data-focus
            value={folder}
            // A folder that Folio hides is not offered, but the file can be in one.
            placeholder={folder}
            options={[
              { value: '', label: 'Vault root' },
              ...tree.folders
                .filter(({ path }) => !moving.some((entry) => invalidParent(entry, path)))
                .map(({ path }) => path),
            ]}
            onChange={(path) => {
              setFolder(path)
              setError('')
            }}
          />
        </label>
        {(stale || error) && (
          <p role="alert">{error || 'This item moved or was deleted. Reopen it to continue.'}</p>
        )}
        <footer>
          <button
            className="primary"
            type="submit"
            disabled={busy || stale || moving.every(({ path }) => dirname(path) === folder)}
          >
            Move
          </button>
        </footer>
      </form>
    </Modal>
  )
}
