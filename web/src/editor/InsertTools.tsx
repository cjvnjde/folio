import { Menu } from '@base-ui/react/menu'
import {
  ChartBar,
  Code,
  CodeXml,
  FileCode,
  Image,
  Info,
  ListCollapse,
  ListFilter,
  Minus,
  Paperclip,
  PlusSquare,
  Radical,
  Sigma,
  Table2,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import { TextMenu } from '../assistant/TextMenu'
import type { AssistantProps, BlockKind } from '../types'

export const insertBlocks: [BlockKind, string, LucideIcon][] = [
  ['image', 'Image or video', Image],
  ['table', 'Table', Table2],
  ['divider', 'Divider', Minus],
  ['callout', 'Callout', Info],
  ['details', 'Collapsible', ListCollapse],
  ['view', 'Dynamic view', ListFilter],
  ['diagram', 'Diagram', Workflow],
  ['inlineCode', 'Inline code', Code],
  ['code', 'Code block', CodeXml],
  ['html', 'HTML preview', FileCode],
  ['chart', 'Live chart', ChartBar],
  ['equation', 'Equation', Radical],
  ['math', 'Equation block', Sigma],
  ['file', 'Attach files…', Paperclip],
]

export function InsertTools({ editor }: Pick<AssistantProps, 'editor'>) {
  const add = (kind: BlockKind) => editor.current?.insertBlock(kind)
  return (
    <div role="group" aria-label="Insert" className="insert-tools">
      <TextMenu editor={editor} compact />
      <Menu.Root>
        <Menu.Trigger className="icon" title="Insert block" aria-label="Insert block">
          <PlusSquare />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="z-50" sideOffset={5}>
            <Menu.Popup className="menu" finalFocus={false}>
              {insertBlocks.map(([kind, label, Icon]) => (
                <Menu.Item key={kind} onClick={() => add(kind)}>
                  <Icon />
                  {label}
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  )
}
