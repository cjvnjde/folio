import type { Entry } from '../api'
import { byName, folded } from '../lib/text'
import { properties } from '../markdown/properties'
import { automationNotes, skillNotes } from './noteFolders'
import { basename, dirname } from './paths'

// A skill is a note in the Skills folder at the root of the vault: either a single
// note (Skills/Meeting notes.md) or a folder with Skill.md / SKILL.md and optional
// companion files. internal/templates/skills.go has the same rules.

export const { path: skillFolder } = skillNotes
export const { notes: automationEntries, path: automationFolder } = automationNotes

/** A skill discovered in the Skills folder. */
export interface SkillEntry {
  entry: Entry
  /** Path below Skills without .md, or folder path below Skills for a folder skill. */
  name: string
  /** Short display name (the last segment of name). */
  title: string
  /** The skill's folder path when backed by Skill.md, or empty for a single-note skill. */
  dir: string
  /** Companion file paths inside dir for a folder skill. */
  files: string[]
}

/** Parsed frontmatter settings of a skill note. */
export interface SkillMeta {
  description: string
  folders: string[]
  manual: boolean
  servers: string[]
}

const isSkillEntryFile = (path: string) => basename(path).toLowerCase() === 'skill.md'

/**
 * All skills in the vault, sorted by name. Supports both single-note skills
 * (Skills/Name.md) and folder skills (Skills/Name/Skill.md with companion files).
 */
export function skillEntries(entries: Entry[]): SkillEntry[] {
  const live = entries.filter((entry) => !entry.deleted && skillNotes.has(entry.path))
  const candidates = live
    .filter(
      (entry) => entry.kind === 'note' && isSkillEntryFile(entry.path) && skillNotes.has(dirname(entry.path)),
    )
    .map((entry) => ({ entry, dir: dirname(entry.path) }))
    .sort(
      (a, b) =>
        a.dir.split('/').length - b.dir.split('/').length || folded(a.dir).localeCompare(folded(b.dir)),
    )

  const skillDirs = new Map<string, Entry>()
  const dirOrder: string[] = []
  const insideDir = (path: string) => {
    const f = folded(path)
    return dirOrder.find((dir) => f.startsWith(`${folded(dir)}/`))
  }
  for (const { entry, dir } of candidates) {
    if (insideDir(dir)) continue
    skillDirs.set(dir, entry)
    dirOrder.push(dir)
  }

  const companions = new Map<string, string[]>()
  const singles: Entry[] = []
  for (const entry of live) {
    const dir = insideDir(entry.path)
    if (dir) {
      if (entry.kind !== 'folder' && entry.id !== skillDirs.get(dir)?.id) {
        const list = companions.get(dir)
        if (list) list.push(entry.path)
        else companions.set(dir, [entry.path])
      }
      continue
    }
    if (entry.kind === 'note') singles.push(entry)
  }

  const prefixLen = skillNotes.name.length + 1
  const out: SkillEntry[] = []
  for (const dir of dirOrder) {
    const entry = skillDirs.get(dir)!
    const name = dir.slice(prefixLen)
    const files = (companions.get(dir) ?? []).sort(byName)
    out.push({ entry, name, title: basename(name), dir, files })
  }
  for (const entry of singles) {
    const name = entry.path.slice(prefixLen).replace(/\.md$/i, '')
    out.push({ entry, name, title: basename(name), dir: '', files: [] })
  }
  return out.sort((a, b) => byName(a.name, b.name))
}

/** Reads a skill's frontmatter properties. */
export function skillMeta(text: string): SkillMeta {
  const { fields } = properties(text)
  const field = (name: string) => fields.find((f) => f.name === name)
  const description = field('description')?.value.trim() ?? ''
  const rawFolder = field('folder')
  const folders = rawFolder
    ? (rawFolder.type === 'List' ? rawFolder.value.split(',') : [rawFolder.value])
        .map((item) => item.trim().replace(/^\/+|\/+$/g, '') || '/')
        .filter((item, i, all) => item && all.indexOf(item) === i)
    : []
  const manualField = field('manual')
  const manual = manualField?.type === 'Checkbox' && manualField.value === 'true'
  const rawServers = field('servers')
  const servers = rawServers
    ? rawServers.value
        .split(',')
        .map((item) => item.trim().replace(/^@/, ''))
        .filter((item, i, all) => item && all.indexOf(item) === i)
    : []
  return { description, folders, manual, servers }
}

/** Whether a skill's folder restriction matches any of the active vault paths. */
export function skillAppliesTo(folders: string[], targets: string[]): boolean {
  if (!folders.length) return true
  for (const folder of folders) {
    const trimmed = folder.replace(/^\/+|\/+$/g, '')
    if (!trimmed) return true
    const prefix = `${folded(trimmed)}/`
    for (const target of targets) {
      const t = target.replace(/^\/+|\/+$/g, '')
      if (t && `${folded(t)}/`.startsWith(prefix)) return true
    }
  }
  return false
}
