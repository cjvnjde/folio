import {
  Box,
  Brain,
  FileText,
  MessageSquarePlus,
  Paperclip,
  ScanText,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import type { AIConfig, Entry } from '../api'
import type { SourceRange } from '../markdown/passages'
import type { PromptDraft } from './drafts'
import type { modelInUse } from './models'
import type { Picker } from './usePromptPicker'

// What the lists above the prompt offer. usePromptPicker keeps which list is
// open, and PromptPicker shows it.

export interface Choice {
  icon: LucideIcon
  label: string
  hint?: string
  selected?: boolean
  submenu?: boolean
  choose: () => void
}

type ModelInUse = ReturnType<typeof modelInUse>

/** Finds files by path. */
export function findFiles(files: Iterable<Entry>, query: string, except: Set<string>) {
  const needle = query.toLowerCase()
  return [...files].filter((file) => !except.has(file.id) && file.path.toLowerCase().includes(needle))
}

export function fileChoices(files: Entry[], choose: (file: Entry) => void): Choice[] {
  return files.map((file) => ({
    icon: file.kind === 'note' ? FileText : Paperclip,
    label: file.path,
    choose: () => choose(file),
  }))
}

export function passageChoice(passage: SourceRange, choose: () => void): Choice {
  return {
    icon: ScanText,
    label: 'Selection',
    hint: passage.quote.replace(/\s+/g, ' ').slice(0, 60),
    choose,
  }
}

export function modelChoices(
  ai: AIConfig,
  { model }: ModelInUse,
  { reasoningEffort }: PromptDraft,
  choose: (change: Partial<PromptDraft>) => void,
): Choice[] {
  return Object.entries(ai.models).map(([name, levels]) => ({
    icon: Box,
    label: name,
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

/** The commands behind "+" and "/". Leaves out what the prompt has no use for now. */
export function commandChoices(
  available: {
    ai: AIConfig
    use: ModelInUse
    /** Another file fits, and the vault has one. */
    room: boolean
    files: boolean
  },
  actions: {
    open: (kind: Picker['kind']) => void
    upload: () => void
    newChat: () => void
  },
): Choice[] {
  const { ai, use, room, files } = available
  const commands: (Choice | false)[] = [
    room &&
      files && {
        icon: Paperclip,
        label: 'From vault',
        hint: 'Attach an existing note or file',
        submenu: true,
        choose: () => actions.open('files'),
      },
    room && {
      icon: Upload,
      label: 'From device',
      hint: 'Upload to vault and attach',
      choose: actions.upload,
    },
    ai.configured &&
      !!Object.keys(ai.models).length && {
        icon: Box,
        label: 'Model',
        hint: use.model,
        submenu: true,
        choose: () => actions.open('models'),
      },
    ai.configured &&
      !!use.levels.length && {
        icon: Brain,
        label: 'Effort',
        hint: use.effort ?? 'Default',
        submenu: true,
        choose: () => actions.open('effort'),
      },
    { icon: MessageSquarePlus, label: 'New chat', hint: 'Start fresh', choose: actions.newChat },
  ]
  return commands.filter((command) => command !== false)
}

/** The choices with what is typed in their name, or for commands at the start of their hint. */
export function matching(choices: Choice[], query: string, hints = false) {
  const needle = query.toLowerCase()
  return choices.filter(
    ({ label, hint }) =>
      label.toLowerCase().includes(needle) || (hints && hint?.toLowerCase().startsWith(needle)),
  )
}
