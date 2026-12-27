import type { Entry } from '../api'
import { iconFolder, iconPath, ownIconFolder } from '../vault/paths'
import { label, splitTitle } from '../vault/titles'
import { normalize } from './normalize'

/** A picture that the owner can give to any note. */
export interface OwnIcon {
  /** A file with it. */
  entry: Entry
  name: string
  /** The files that keep it while no note has it. */
  kept: Entry[]
  /** The titles of the notes that have it. */
  notes: string[]
}

const isIcon = (entry: Entry) =>
  !entry.deleted && entry.kind === 'asset' && entry.path.startsWith(`${iconFolder}/`)
const isKept = (entry: Entry) => entry.path.startsWith(`${ownIconFolder}/`)

/**
 * The pictures that the owner uploaded or had painted, and those that notes have. Each of
 * them once, and what came last first.
 */
export function ownIcons(entries: Entry[]): OwnIcon[] {
  const files = entries.filter(isIcon)
  if (!files.length) return []
  const icons = new Map<string, OwnIcon>()
  for (const file of files.filter(isKept)) {
    const name = file.path.slice(ownIconFolder.length + 1).replace(/\.\w+$/, '')
    const key = file.hash || file.id
    const same = icons.get(key)
    if (same) same.kept.push(file)
    else icons.set(key, { entry: file, name, kept: [file], notes: [] })
  }
  const pictures = new Map(files.map((file) => [file.path, file]))
  for (const note of entries) {
    const file = note.deleted || note.kind !== 'note' ? undefined : pictures.get(iconPath(note.id))
    // Before the server has a file it has no hash. Then the note got a copy of one that is kept.
    if (!file?.hash) continue
    const { title } = splitTitle(label(note))
    const same = icons.get(file.hash)
    if (!same) icons.set(file.hash, { entry: file, name: title, kept: [], notes: [title] })
    else {
      same.notes.push(title)
      // A copy that a note gets later changes neither its place nor its name.
      if (!same.kept.length && time(file) < time(same.entry))
        Object.assign(same, { entry: file, name: title })
    }
  }
  return [...icons.values()].sort((a, b) => time(b.entry) - time(a.entry))
}
const time = ({ editedAt }: Entry) => (editedAt ? Date.parse(editedAt) : 0)

/** Whether another file still has this picture when a note loses it. */
export const keptElsewhere = (entries: Entry[], picture: Entry) =>
  !picture.hash ||
  entries.some((entry) => isIcon(entry) && entry.id !== picture.id && entry.hash === picture.hash)

/** The icons with all words of a search in their name. */
export function searchOwnIcons(query: string, icons: OwnIcon[]) {
  const words = normalize(query)
    .split(/[\s,]+/)
    .filter(Boolean)
  return icons.filter(({ name }) => {
    const text = normalize(name)
    return words.every((word) => text.includes(word))
  })
}

/** A file name from the words that describe an icon. */
export function iconName(description: string) {
  const text = description
    .normalize()
    .replace(/[\p{Cc}/\\:*?"<>|%]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
  return Array.from(text).slice(0, 60).join('').trim() || 'icon'
}
