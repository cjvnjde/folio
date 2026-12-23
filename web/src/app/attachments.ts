import { drawingPath, imagePath, videoPath } from '../vault/fileTypes'
import { relative } from '../vault/paths'

/** A file that was added to a note, and where the vault keeps it. */
export interface Attached {
  file: { name: string; type: string }
  path: string
}

/** The Markdown that shows new attachments in the note with this path. */
export function attachmentLinks(note: string, attached: Attached[]) {
  let links = ''
  let gallery = false
  for (const { file, path } of attached) {
    const label = file.name.replace(/\.[^.]+$/, '').replace(/[[\]\\]/g, '\\$&')
    const picture = file.type.startsWith('image/') || imagePath.test(file.name) || videoPath.test(file.name)
    const embed =
      picture ||
      drawingPath.test(file.name) ||
      /^(audio|video)\//.test(file.type) ||
      /\.html?$/i.test(file.name)
    // Pictures side by side on one line show as a gallery.
    if (links) links += picture && gallery ? ' ' : '\n'
    links += `${embed ? '!' : ''}[${label}](${relative(note, path)})`
    gallery = picture
  }
  return links
}
