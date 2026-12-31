import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import type { Passage, ServerInfo } from '../../api'
import type { ChatLink } from '../../chats/links'
import type { SkillEntry } from '../../vault/skills'
import { chatLabel } from '../message/chatLabel'
import { partButton } from '../message/parts'

// The underlying draft still contains the complete vault path, including
// spaces. Display the attachment as a single deletable unit.
class FileWidget extends WidgetType {
  constructor(readonly path: string) {
    super()
  }
  override eq(other: FileWidget) {
    return this.path === other.path
  }
  toDOM() {
    const button = document.createElement('button')
    button.className = 'ai-mention'
    button.type = 'button'
    button.dataset.preview = this.path
    button.setAttribute('aria-label', 'Show path for ' + this.path)
    button.textContent = '@' + this.path.split('/').at(-1)
    return button
  }
}

/** A skill invoked with "/". The draft keeps "/Name". */
class SkillWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly path: string,
  ) {
    super()
  }
  override eq(other: SkillWidget) {
    return this.name === other.name && this.path === other.path
  }
  toDOM() {
    const button = document.createElement('button')
    button.className = 'ai-mention'
    button.type = 'button'
    button.dataset.preview = this.path
    button.setAttribute('aria-label', 'Show path for ' + this.path)
    button.textContent = '/' + this.name
    return button
  }
}

/** The label of a part. The draft has it as "@quote:2". */
class PartWidget extends WidgetType {
  constructor(readonly part: Passage) {
    super()
  }
  override eq(other: PartWidget) {
    return this.part === other.part
  }
  toDOM() {
    return partButton(this.part)
  }
}

/** The label of another chat. The draft has it as a link. */
class ChatWidget extends WidgetType {
  constructor(readonly chat: ChatLink) {
    super()
  }
  override eq({ chat }: ChatWidget) {
    return this.chat.title === chat.title && this.chat.address === chat.address
  }
  toDOM() {
    return chatLabel(this.chat)
  }
}

interface Place {
  from: number
  to: number
}
export type FileMention = Place & { entry: { path: string } }
export type PartMention = Place & { passage: Passage }
export type ServerMention = Place & { server: ServerInfo }
export type SkillMention = Place & { skill: SkillEntry }

// Marks for what the prompt refers to. Prompt finds these places in the text
// and sets them after each edit, which removes the old ones.
function referenceMarks<T extends Place>(decoration: (item: T) => Decoration) {
  const set = StateEffect.define<T[]>()
  const field = StateField.define({
    create: () => Decoration.none,
    update(previous, tr) {
      for (const effect of tr.effects)
        if (effect.is(set))
          return Decoration.set(effect.value.map((item) => decoration(item).range(item.from, item.to)))
      return tr.docChanged ? Decoration.none : previous
    },
    provide: (field) => [
      EditorView.decorations.from(field),
      EditorView.atomicRanges.of((view) => view.state.field(field)),
    ],
  })
  return { set, field }
}

const files = referenceMarks<FileMention>(({ entry }) =>
  Decoration.replace({ widget: new FileWidget(entry.path) }),
)
const parts = referenceMarks<PartMention>(({ passage }) =>
  Decoration.replace({ widget: new PartWidget(passage) }),
)
const chats = referenceMarks<ChatLink>((chat) => Decoration.replace({ widget: new ChatWidget(chat) }))
const servers = referenceMarks<ServerMention>(({ server }) =>
  Decoration.mark({
    class: 'ai-server',
    attributes: { 'data-preview': `MCP server ${server.host}`, spellcheck: 'false' },
  }),
)
const skills = referenceMarks<SkillMention>(({ skill }) =>
  Decoration.replace({ widget: new SkillWidget(skill.name, skill.entry.path) }),
)

/** What a message refers to, by its place in the text. */
interface References {
  files: FileMention[]
  parts: PartMention[]
  chats: ChatLink[]
  servers: ServerMention[]
  skills: SkillMention[]
}

/** Shows files, parts, chats, servers and skills as units that are moved over and deleted whole. */
export const references = [files.field, parts.field, chats.field, servers.field, skills.field]
export const hasReferences = (state: EditorState) => references.some((field) => state.field(field).size > 0)
export const setReferences = (named: References) => [
  files.set.of(named.files),
  parts.set.of(named.parts),
  chats.set.of(named.chats),
  servers.set.of(named.servers),
  skills.set.of(named.skills),
]
