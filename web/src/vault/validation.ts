import type { Entry } from '../api'

// The same rules as internal/vault/paths.go. The server checks them again;
// here they stop a change before it is stored for sync.

export const bytes = (text: string) => new Blob([text]).size

export function validateText(text: string) {
  if (text.includes('\0') || /[\ud800-\udfff]/u.test(text)) throw new Error('The note contains invalid text.')
  if (bytes(text) > 4 * 1024 * 1024)
    throw new Error('Note exceeds 4 MiB. Export a copy or shorten the note before syncing.')
}

export function validatePath(entries: Entry[], path: string, kind: Entry['kind'], id?: string) {
  const parts = path.split('/')
  if (
    parts.some((p) => !p || /^(?:\.|%2e)/i.test(p) || p.trim() !== p || bytes(p) > 255) ||
    bytes(path) > 4095 ||
    /[\p{Cc}:\\]|%2f|%5c/iu.test(path)
  ) {
    throw new Error('Use a visible filename without reserved characters or empty path segments.')
  }
  if (kind !== 'folder' && /\.md$/i.test(path) !== (kind === 'note'))
    throw new Error('Only notes can have a .md extension.')
  for (const entry of entries) {
    if (entry.deleted) continue
    if (entry.id !== id && path === entry.path)
      throw new Error('A file or folder with this name already exists.')
    if (!path.startsWith(entry.path + '/')) continue
    if (entry.id === id) throw new Error('A folder cannot be moved inside itself.')
    if (entry.kind !== 'folder') throw new Error(`${entry.path} is not a folder.`)
  }
}
