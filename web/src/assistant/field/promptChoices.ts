import Fuse from 'fuse.js'
import {
  Box,
  Brain,
  FileText,
  Folder,
  MessageCircle,
  MessageSquarePlus,
  Paperclip,
  Plug,
  Image,
  Quote,
  ScanText,
  Sparkles,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import type { AIConfig, ChatInfo, Entry, Passage, ServerInfo } from '../../api'
import { rank } from '../../editor/insert/slash'
import type { Quoted } from '../../markdown/passages'
import { day } from '../../vault/dates'
import { distance, matchFiles } from '../../vault/fileSearch'
import { hiddenLast } from '../../vault/hidden'
import { pageName } from '../../vault/fileTypes'
import { basename, dirname } from '../../vault/paths'
import { formatModelLabel } from '../../lib/modelName'
import { folded, startOf } from '../../lib/text'
import { standalone } from '../../vault/projects'
import { skillAppliesTo, type SkillEntry, type SkillMeta } from '../../vault/skills'
import { label, splitTitle } from '../../vault/titles'
import type { PromptDraft } from '../message/drafts'
import type { modelInUse } from '../state/models'
import { partName } from '../message/parts'
import { partWords } from '../message/partWords'
import type { MessageField } from './useMessageField'
import type { Picker } from './usePromptPicker'
import type { ListedSkill } from './useSkills'

// What the lists above the prompt offer. usePromptPicker keeps which list is
// open, and PromptPicker shows it.

export interface Choice {
  /** For choices that can have the same label as another one. */
  id?: string
  /** The first of another kind. A line sets it apart from what is above. */
  apart?: boolean
  icon: LucideIcon
  label: string
  /** The label is short and stays whole. Only the hint is cut. */
  whole?: boolean
  /** The label can be a sentence. It is cut before the hint is. */
  long?: boolean
  hint?: string
  /** Other words that find this command when typed. */
  aliases?: string[]
  /** The assistant is at work there. */
  works?: boolean
  /** The owner hid this file. */
  hidden?: boolean
  selected?: boolean
  submenu?: boolean
  choose: () => void
}

type ModelInUse = ReturnType<typeof modelInUse>

const shownFiles = 50

/**
 * Finds files and folders by path, or all in their order. An "@" in the prompt can start ordinary words
 * too, so what is `typed` there has to be in the path. The search field forgives mistakes.
 * What the owner hid comes last.
 */
export function fileFinder(files: Entry[], typed: boolean, hides: (file: Entry) => boolean = () => false) {
  const fuse = new Fuse(typed ? [] : files, { keys: ['path'], threshold: 0.4, ignoreLocation: true })
  function find(query: string) {
    if (!query) return files
    if (!typed) return fuse.search(query).map((hit) => hit.item)
    const named = files.filter((file) => folded(file.path).includes(folded(query)))
    return matchFiles(named, query)
  }
  return (query: string, except: Set<string>) =>
    hiddenLast(
      find(query).filter((file) => !except.has(file.id)),
      hides,
    ).slice(0, shownFiles)
}

export function fileChoices(
  files: Entry[],
  choose: (file: Entry) => void,
  hides: (file: Entry) => boolean = () => false,
): Choice[] {
  return files.map((file) => ({
    id: file.id,
    icon: { note: FileText, asset: Paperclip, folder: Folder }[file.kind],
    label: label(file),
    hint: dirname(file.path),
    hidden: hides(file),
    choose: () => choose(file),
  }))
}

const latestChats = 3

/**
 * The other chats behind an "@", the latest first: the last ones, or all with what is typed in
 * their name or in that of their note.
 */
export function chatChoices(
  chats: ChatInfo[],
  query: string,
  entries: Entry[],
  choose: (chat: ChatInfo) => void,
): Choice[] {
  const needle = folded(query.trim())
  // An "@" with a space after it starts ordinary words.
  if (query && !needle) return []
  const notes = new Map(chats.some((chat) => chat.documentId) ? entries.map((one) => [one.id, one]) : [])
  return chats
    .map((chat) => {
      const entry = notes.get(chat.documentId ?? '')
      return { chat, note: entry && standalone(entry).title }
    })
    .filter(({ chat, note = '' }) => [chat.title, note].some((name) => folded(name).includes(needle)))
    .slice(0, needle ? shownFiles : latestChats)
    .map(({ chat, note }) => ({
      id: `chat:${chat.id}`,
      icon: MessageCircle,
      label: chat.title,
      long: true,
      hint: [note, day(chat.at)].filter(Boolean).join(' · '),
      works: chat.running,
      choose: () => choose(chat),
    }))
}

/**
 * Files, folders and chats in one list, the closest to what is typed first. A file wins over a chat that is
 * as close, and what the owner hid comes last.
 */
export const closestFirst = (files: Choice[], chats: Choice[], query: string) =>
  hiddenLast(
    [...files, ...chats]
      .map((choice) => ({ choice, away: distance(splitTitle(choice.label).title, query) }))
      .sort((a, b) => a.away - b.away)
      .map(({ choice }) => choice),
    ({ hidden }) => !!hidden,
  )

/** The MCP servers behind an "@", which finds them by a part of their name. */
export function serverChoices(
  servers: Iterable<ServerInfo>,
  query: string,
  choose: (server: ServerInfo) => void,
): Choice[] {
  return [...servers]
    .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()))
    .map((server) => ({
      id: `server:${server.name}`,
      icon: Plug,
      label: server.name,
      hint: server.host,
      choose: () => choose(server),
    }))
}

/** What is selected now, to point at. */
export function selectionChoice(part: Quoted, entries: Entry[], choose: () => void): Choice {
  const path = entries.find(({ id }) => id === part.file)?.path
  const hint = startOf(partWords(part) || (path ? basename(path) : ''), 80) || undefined
  return { icon: ScanText, label: 'Selection', whole: true, hint, choose }
}

/** The parts of the chat behind an "@", which finds them by their name, words and file. */
export function partChoices(
  parts: Passage[],
  query: string,
  entries: Entry[],
  choose: (part: Passage) => void,
): Choice[] {
  const needle = folded(query.trim())
  return parts
    .toSorted((a, b) => Number(!!a.image) - Number(!!b.image) || a.id - b.id)
    .map((part) => {
      const path = entries.find(({ id }) => id === part.file)?.path
      const place = path && pageName(path, part.page)
      const file = path && basename(path) + (place ? `, ${place}` : '')
      return { part, name: partName(part).slice(1), words: partWords(part), file }
    })
    .filter(({ name, words, file = '' }) => folded(`${name} ${words} ${file}`).includes(needle))
    .map(({ part, name, words, file }) => ({
      id: name,
      icon: part.image ? Image : Quote,
      label: name,
      whole: true,
      hint: startOf(words || file || '', 80) || undefined,
      choose: () => choose(part),
    }))
}

export function modelChoices(
  ai: AIConfig,
  { model }: ModelInUse,
  { reasoningEffort }: PromptDraft,
  choose: (change: Partial<PromptDraft>) => void,
): Choice[] {
  return Object.entries(ai.models).map(([name, levels]) => ({
    icon: Box,
    label: formatModelLabel(name, ai.providers),
    hint: [ai.advanced?.model === name && 'Advanced', ai.cheap?.model === name && 'Cheap']
      .filter(Boolean)
      .join(', '),
    selected: name === model,
    choose: () =>
      choose({
        model: name === ai.model ? undefined : name,
        reasoningEffort: reasoningEffort && levels.includes(reasoningEffort) ? reasoningEffort : undefined,
      }),
  }))
}

export function effortChoices(
  { levels, chosenEffort, defaultEffort }: ModelInUse,
  choose: (change: Partial<PromptDraft>) => void,
): Choice[] {
  return [undefined, ...levels].map((level) => ({
    icon: Brain,
    label: level ?? 'Default',
    hint: level === undefined ? defaultEffort : undefined,
    selected: level === chosenEffort,
    choose: () => choose({ reasoningEffort: level }),
  }))
}

/** What the "@" of a message offers: parts of the chat, other chats, MCP servers and files. */
export function mentionChoices(
  field: MessageField,
  { pointed, chats, query }: { pointed: Choice[]; chats: ChatInfo[]; query: string },
): Choice[] {
  const others = field.chats(chats, query)
  const [servers, files] = [field.servers(query), field.files(query)]
  if (query) return [...pointed, ...servers, ...closestFirst(files, others, query)]
  const rest = [...servers, ...files]
  if (others.length && rest.length) rest[0] = { ...rest[0], apart: true }
  return [...pointed, ...others, ...rest]
}

/** The commands behind "+" and "/". Leaves out what the field has no use for now. */
export function commandChoices(
  available: {
    /** Another file fits, and the vault has one. */
    room: boolean
    files: boolean
    /** The model of the message, where it can be another one. */
    model?: { ai: AIConfig; use: ModelInUse }
  },
  actions: {
    open: (kind: Picker['kind']) => void
    upload: () => void
    /** Only in a chat. */
    newChat?: () => void
  },
): Choice[] {
  const { room, files, model } = available
  const commands: (Choice | false | undefined)[] = [
    room &&
      files && {
        icon: Paperclip,
        label: 'From vault',
        whole: true,
        hint: 'Attach an existing note, file or folder',
        submenu: true,
        choose: () => actions.open('files'),
      },
    room && {
      icon: Upload,
      label: 'From device',
      whole: true,
      hint: 'Upload to vault and attach',
      aliases: ['file'],
      choose: actions.upload,
    },
    model &&
      !!Object.keys(model.ai.models).length && {
        icon: Box,
        label: 'Model',
        hint: formatModelLabel(model.use.model, model.ai.providers),
        submenu: true,
        choose: () => actions.open('models'),
      },
    model &&
      !!model.use.levels.length && {
        icon: Brain,
        label: 'Effort',
        hint: model.use.effort ?? 'Default',
        aliases: ['thinking'],
        submenu: true,
        choose: () => actions.open('effort'),
      },
    actions.newChat && {
      icon: MessageSquarePlus,
      label: 'New chat',
      hint: 'Start fresh',
      aliases: ['clear'],
      choose: actions.newChat,
    },
  ]
  return commands.filter((command) => !!command)
}

const unread: SkillMeta = { description: '', folders: [], manual: false }

/**
 * The skills matching the query after "/", in-scope and global ones first.
 * They follow the chat commands, with no separate /skills prefix command.
 */
export function skillChoices(
  skills: ListedSkill[],
  query: string,
  activePaths: string[],
  insert: (skill: SkillEntry) => void,
): Choice[] {
  const needle = query.trim()
  return skills
    .map(({ skill, meta = unread }) => {
      const inScope = skillAppliesTo(meta.folders, activePaths)
      const folderHint =
        meta.folders.length && !meta.folders.includes('/') ? meta.folders.join(', ') : undefined
      const subfolder = skill.name.includes('/')
        ? skill.name.slice(0, skill.name.lastIndexOf('/'))
        : undefined
      const choice: Choice = {
        id: skill.entry.id,
        icon: Sparkles,
        label: skill.title,
        hint: meta.description || folderHint || subfolder,
        choose: () => insert(skill),
      }
      const score = Math.max(
        rank({ label: skill.title }, query),
        rank({ label: skill.name }, query),
        needle && meta.description && folded(meta.description).includes(folded(needle)) ? 2 : 0,
      )
      return { choice, score, inScope }
    })
    .filter(({ score }) => score > (needle ? 1 : 0))
    .sort((a, b) => Number(b.inScope) - Number(a.inScope) || b.score - a.score)
    .map(({ choice }, index) => ({ ...choice, apart: !index }))
}

/** The choices with what is typed in their name, in an alias, or for commands at the start of their hint. */
export function matching(choices: Choice[], query: string, hints = false) {
  const needle = query.toLowerCase()
  return choices.filter(
    ({ label, hint, aliases }) =>
      label.toLowerCase().includes(needle) ||
      aliases?.some((alias) => alias.toLowerCase().startsWith(needle)) ||
      (hints && hint?.toLowerCase().startsWith(needle)),
  )
}
