import { Menu } from '@base-ui/react/menu'
import { PlusSquare } from 'lucide-react'
import { TextMenu } from '../assistant/TextMenu'
import { MenuPopup } from '../MenuPopup'
import type { AssistantProps } from '../assistant/types'
import { BlockIcon } from './BlockIcon'
import { insertBlocks } from './blocks'

export function InsertTools({ editor }: Pick<AssistantProps, 'editor'>) {
  return (
    <div role="group" aria-label="Insert" className="insert-tools">
      <TextMenu editor={editor} compact />
      <Menu.Root>
        <Menu.Trigger className="icon" title="Insert block" aria-label="Insert block">
          <PlusSquare />
        </Menu.Trigger>
        <MenuPopup finalFocus={false}>
          {insertBlocks.map(({ action, label, icon }) => (
            <Menu.Item key={action} onClick={() => editor.current?.insertBlock(action)}>
              <BlockIcon name={icon} />
              {label}
            </Menu.Item>
          ))}
        </MenuPopup>
      </Menu.Root>
    </div>
  )
}
