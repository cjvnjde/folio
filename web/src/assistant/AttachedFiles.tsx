import { Paperclip, X } from 'lucide-react'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { hasThumbnail, Thumbnail } from './Thumbnail'

/** The files an unsent prompt names. */
export function AttachedFiles({
  files,
  vault,
  locked,
  remove,
}: {
  files: Entry[]
  vault: Vault
  locked: boolean
  remove: (file: Entry) => void
}) {
  return (
    <div className="ai-files" role="group" aria-label="Attached files">
      {files.map((file) => (
        <div key={file.id} className={hasThumbnail(file) ? 'ai-file-preview' : 'ai-file'} title={file.path}>
          {hasThumbnail(file) ? (
            <Thumbnail file={file} vault={vault} />
          ) : (
            <>
              <Paperclip size={14} />
              <span>{file.path.split('/').at(-1)}</span>
            </>
          )}
          <button
            type="button"
            aria-label={'Remove ' + file.path}
            title="Remove"
            disabled={locked}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => remove(file)}
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}
