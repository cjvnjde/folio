import { saveFile } from '../lib/saveFile'
import { basename } from './paths'

/** Downloads a note as the Markdown file it is. */
export const saveNote = (path: string, text: string) =>
  saveFile(basename(path), new Blob([text], { type: 'text/markdown;charset=utf-8' }))
