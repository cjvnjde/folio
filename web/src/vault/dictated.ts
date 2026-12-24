import { audioPath, linkedFile } from './fileTypes'

// What dictated text leaves behind: an ordinary link to its recording, right after its
// last word. The editor shows it as a small microphone. Anywhere else it is a link that
// says what it is.

/** The label of the link, with the length of the recording if that is known. */
export const dictatedLabel = (length?: string) => (length ? `Dictated ${length}` : 'Dictated')

/** Whether a link is such a mark. */
export const isDictated = (label: string, target: string) =>
  /^Dictated(?: [\d:]+)?$/.test(label) && audioPath.test(linkedFile(target))
