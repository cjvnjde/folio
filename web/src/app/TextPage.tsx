import { Suspense } from 'react'
import type { Entry } from '../api'
import { saveAsset } from '../editor/media/asset'
import { errorMessage } from '../lib/errors'
import { lazyPart } from '../lib/lazyPart'
import { fileSize } from '../lib/text'
import type { Vault } from '../sync/types'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { notify } from '../ui/Toasts'
import { textLook } from '../vault/fileTypes'
import { basename } from '../vault/paths'

const OpenTable = lazyPart(() => import('../editor/files/OpenTable').then((part) => part.OpenTable))
const FileText = lazyPart(() => import('../editor/files/FileText').then((part) => part.FileText))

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
            <OpenTable entry={entry} assetURL={vault.assetURL} editAsset={vault.editAsset} onError={notify} />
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
