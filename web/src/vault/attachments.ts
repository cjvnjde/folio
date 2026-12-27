import { errorMessage } from '../lib/errors'
import { picturePath, showsInNote } from './fileTypes'
import { relative } from './paths'

/** A file that was added to a note, and where the vault keeps it. */
export interface Attached {
  file: { name: string; type: string }
  path: string
}

/**
 * Uploads files one after the other. One bad file doesn't hold back the others, and `tell` gets
 * its name. This only fails when no file at all could be uploaded.
 */
export async function uploadEach(
  files: File[],
  upload: (file: File) => Promise<{ path: string }>,
  tell: (message: string) => void,
) {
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
  if (error && !attached.length) throw error
  if (error) tell(`Could not attach ${failed.join(', ')}. ${errorMessage(error)}`)
  return attached
}

/** The Markdown that shows new attachments in the note with this path. */
export function attachmentLinks(note: string, attached: Attached[]) {
  let links = ''
  let gallery = false
  for (const { file, path } of attached) {
    const label = file.name.replace(/\.[^.]+$/, '').replace(/[[\]\\]/g, '\\$&')
    const picture = file.type.startsWith('image/') || picturePath.test(file.name)
    const embed = picture || /^(audio|video)\//.test(file.type) || showsInNote(file.name)
    // Pictures side by side on one line show as a gallery.
    if (links) links += picture && gallery ? ' ' : '\n'
    links += `${embed ? '!' : ''}[${label}](${relative(note, path)})`
    gallery = picture
  }
  return links
}
