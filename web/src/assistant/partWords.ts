import type { Entry } from '../api'
import { imageTarget } from '../editor/media/imageReference'
import type { Quoted } from '../markdown/passages'
import { plainText } from '../markdown/plain'
import { imagePath } from '../vault/fileTypes'

/** The words of a part on one line. A picture has none. */
export const partWords = ({ quote, place = '', file }: Quoted) =>
  (file ? quote || place : plainText(quote).trim() || quote).replace(/\s+/g, ' ').trim()

/** What is selected in a note. A picture goes along as one, and not as its Markdown. */
export function selectedPart(part: Quoted, path: string, entries: Entry[]): Quoted {
  const picture = part.file ? undefined : imageTarget(part.quote, path, entries, imagePath)
  return picture ? { from: 0, to: 0, quote: '', file: picture.entry.id, image: true } : part
}
