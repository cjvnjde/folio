import { Suspense, useEffect, useRef, useState } from 'react'
import type { Entry } from '../api'
import { saveAsset } from '../editor/media/asset'
import { TableFile } from '../editor/files/tableFile'
import { readText } from '../editor/files/textFile'
import { errorMessage } from '../lib/errors'
import { lazyPart } from '../lib/lazyPart'
import { fileSize } from '../lib/text'
import type { Vault } from '../sync/types'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { notify } from '../ui/Toasts'
import { textLook } from '../vault/fileTypes'
import { basename } from '../vault/paths'

const FileTable = lazyPart(() => import('../editor/files/FileTable').then((part) => part.FileTable))
const FileText = lazyPart(() => import('../editor/files/FileText').then((part) => part.FileText))

function TablePage({ entry, vault }: { entry: Entry; vault: Vault }) {
  const { id, path, hash } = entry
  const { assetURL, editAsset } = vault
  const [file, setFile] = useState<TableFile>()
  const shown = useRef<TableFile>(undefined)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    readText(id, assetURL, signal).then(
      (text) => {
        if (shown.current) return shown.current.show(text)
        shown.current = new TableFile(text, {
          tabs: /\.tsv$/i.test(path),
          save: (change) => editAsset(id, async (now) => change(now)),
          onError: notify,
        })
        setFile(shown.current)
      },
      (error: unknown) => signal.aborted || setProblem(errorMessage(error)),
    )
    return () => controller.abort()
  }, [id, path, hash, assetURL, editAsset])
  if (file) return <FileTable file={file} name={basename(path)} />
  return problem && <p className="file-problem">{problem}</p>
}

/** The page of a file with text, which can be changed here: a table as such, and code with its colors. */
export function TextPage({
  entry,
  vault,
  dark,
  vimMode,
  onSave,
}: {
  entry: Entry
  vault: Vault
  dark: boolean
  vimMode: boolean
  onSave: () => void
}) {
  const name = basename(entry.path)
  async function download() {
    try {
      await vault.flush()
      saveAsset(name, await vault.assetURL(entry.id))
    } catch (error) {
      notify(errorMessage(error))
    }
  }
  return (
    <div className="file-page">
      <div className="fr-widget">
        <span className="fr-actions">
          <span className="fr-filename">{entry.size ? `${name} · ${fileSize(entry.size)}` : name}</span>
          <button type="button" className="fr-action" onClick={() => void download()}>
            Download
          </button>
        </span>
      </div>
      <ErrorBoundary>
        <Suspense>
          {textLook(entry) === 'table' ? (
            <TablePage entry={entry} vault={vault} />
          ) : (
            <FileText
              entry={entry}
              openAsset={vault.openAsset}
              dark={dark}
              vimMode={vimMode}
              onSave={onSave}
              onError={notify}
            />
          )}
        </Suspense>
      </ErrorBoundary>
    </div>
  )
}
