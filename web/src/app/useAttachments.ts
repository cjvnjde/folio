import type { Entry } from '../api'
import { rememberPicture } from '../editor/media/picture'
import { videoFileSize } from '../editor/media/video'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import { videoPath } from '../vault/fileTypes'
import { folderFor } from '../vault/paths'
import { attachmentLinks, uploadEach } from '../vault/attachments'

/** Adds files to the vault for a note or a sheet. The setting `assets` names their folder. */
export function useAttachments(doc: Pick<Entry, 'path'>, vault: Vault, assets: string) {
  async function upload(file: File) {
    const entry = await vault.upload(file, folderFor(file.name, assets, doc.path))
    // Reserve the picture's shape before its first preview decodes it.
    if (file.type.startsWith('image/'))
      await createImageBitmap(file).then(
        (bitmap) => {
          rememberPicture(entry.hash || entry.id, bitmap.width, bitmap.height)
          bitmap.close()
        },
        () => undefined,
      )
    else if (videoPath.test(file.name))
      rememberPicture(entry.hash || entry.id, ...(await videoFileSize(file)))
    return entry
  }

  // Gives the Markdown that shows them.
  const attach = async (files: File[]) => attachmentLinks(doc.path, await uploadEach(files, upload, notify))

  return { upload, attach }
}
