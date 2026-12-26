import type { Document } from '../api'
import { rememberPicture } from '../editor/media/picture'
import { videoFileSize } from '../editor/media/video'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import { videoPath } from '../vault/fileTypes'
import { attachmentFolder } from '../vault/paths'
import { attachmentLinks, type Attached } from '../vault/attachments'

/** Adds files to the vault for a note. The setting `assets` names their folder. */
export function useAttachments(doc: Document, vault: Vault, assets: string) {
  async function upload(file: File) {
    const entry = await vault.upload(file, attachmentFolder(assets, doc.path))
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
  async function attach(files: File[]) {
    const attached: Attached[] = []
    const failed: string[] = []
    let error: unknown
    for (const file of files) {
      try {
        attached.push({ file, path: (await upload(file)).path })
      } catch (reason) {
        failed.push(file.name)
        error = reason
      }
    }
    // One bad file doesn't hold back the others.
    if (error && !attached.length) throw error
    if (error) notify(`Could not attach ${failed.join(', ')}. ${errorMessage(error)}`)
    return attachmentLinks(doc.path, attached)
  }

  return { upload, attach }
}
