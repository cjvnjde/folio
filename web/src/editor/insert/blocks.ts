import { calloutStyle, calloutTypes } from '../marks/callouts'
import type { BlockKind } from '../types'
import type { AlignFormat, TextBlock } from '../typing/format'
import type { IconName } from '../parts/icons'

export interface Block<Action> {
  action: Action
  label: string
  icon: IconName
  // Other words that find it after "/".
  aliases?: string
}

// Everything the "/" commands, the menus of the top bar and the writing tools of
// a phone offer, in one order.
export const textBlocks: Block<TextBlock>[] = [
  { action: 'text', label: 'Text', icon: 'type', aliases: 'paragraph plain normal body' },
  { action: 'h1', label: 'Heading 1', icon: 'heading1', aliases: 'title h1 header' },
  { action: 'h2', label: 'Heading 2', icon: 'heading2', aliases: 'subtitle h2 header' },
  { action: 'h3', label: 'Heading 3', icon: 'heading3', aliases: 'h3 header' },
  { action: 'bullet', label: 'Bulleted list', icon: 'bullets', aliases: 'ul unordered' },
  { action: 'number', label: 'Numbered list', icon: 'numbers', aliases: 'ol ordered' },
  { action: 'task', label: 'Checklist', icon: 'checklist', aliases: 'todo to-do task check' },
  { action: 'quote', label: 'Quote', icon: 'quote', aliases: 'blockquote citation' },
]

export const alignBlocks: Block<AlignFormat>[] = [
  { action: 'alignLeft', label: 'Align left', icon: 'alignLeft', aliases: 'left align' },
  { action: 'alignCenter', label: 'Align center', icon: 'alignCenter', aliases: 'center middle align' },
  { action: 'alignRight', label: 'Align right', icon: 'alignRight', aliases: 'right align' },
]

const others: Block<BlockKind>[] = [
  { action: 'table', label: 'Table', icon: 'table', aliases: 'grid columns rows' },
  { action: 'divider', label: 'Divider', icon: 'divider', aliases: 'hr rule line separator' },
  { action: 'callout', label: 'Callout', icon: 'info' },
  {
    action: 'details',
    label: 'Collapsible',
    icon: 'collapsible',
    aliases: 'expand toggle details fold accordion spoiler',
  },
  { action: 'view', label: 'Dynamic view', icon: 'filter', aliases: 'query database list notes' },
  {
    action: 'chart',
    label: 'Chart',
    icon: 'chart',
    aliases: 'graph plot data live bar column line area pie donut',
  },
  { action: 'flowchart', label: 'Flowchart', icon: 'workflow', aliases: 'mermaid diagram chart' },
  { action: 'sequence', label: 'Sequence diagram', icon: 'exchange', aliases: 'mermaid uml' },
  {
    action: 'sheet',
    label: 'Sheet',
    icon: 'sheet',
    aliases: 'spreadsheet excel google sheets calculate formula cells',
  },
  { action: 'canvas', label: 'Canvas', icon: 'shapes', aliases: 'drawing draw sketch whiteboard board' },
  {
    action: 'voice',
    label: 'Voice note',
    icon: 'microphone',
    aliases: 'record recording audio sound speech speak talk dictate transcribe memo',
  },
  { action: 'footnote', label: 'Footnote', icon: 'footnote', aliases: 'source reference remark' },
  { action: 'inlineCode', label: 'Inline code', icon: 'code', aliases: 'monospace' },
  { action: 'code', label: 'Code block', icon: 'codeBlock', aliases: 'snippet pre' },
  { action: 'html', label: 'HTML preview', icon: 'fileCode', aliases: 'embed web page' },
  { action: 'equation', label: 'Equation', icon: 'radical', aliases: 'math formula latex inline' },
  { action: 'math', label: 'Equation block', icon: 'sigma', aliases: 'math formula latex display' },
  { action: 'emoji', label: 'Emoji', icon: 'smile', aliases: 'smiley icon reaction emoticon' },
  { action: 'file', label: 'Attach files…', icon: 'paperclip', aliases: 'upload attachment pdf' },
]

// A menu has one entry for pictures, which then asks where to take them from.
export const insertBlocks: Block<BlockKind>[] = [
  { action: 'image', label: 'Image or video', icon: 'image' },
  ...others,
]

// The "/" commands go to each source directly.
export const insertCommands: Block<BlockKind>[] = [
  { action: 'pictures', label: 'Image or video', icon: 'image', aliases: 'picture photo media movie clip' },
  { action: 'generate', label: 'Generate image', icon: 'sparkles', aliases: 'ai picture create' },
  {
    action: 'linked',
    label: 'Image or video from link',
    icon: 'link',
    aliases: 'url youtube vimeo web embed',
  },
  ...others,
]

// Searching for a callout finds each type of it.
export const calloutCommands: Block<BlockKind>[] = calloutTypes.map(({ type, label, aliases = '' }) => ({
  action: type,
  label,
  icon: calloutStyle(type).icon,
  aliases: `callout alert admonition ${aliases}`,
}))
