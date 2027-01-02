import { Menu } from '@base-ui/react/menu'
import { PlusSquare } from 'lucide-react'
import { AlignMenu } from './AlignMenu'
import { TextMenu } from './TextMenu'
import { MenuPopup, MenuRoot } from '../../ui/MenuPopup'
import type { EditorRef } from '../types'
import { BlockIcon } from '../parts/BlockIcon'
import { insertBlocks } from './blocks'

export function InsertTools({ editor }: { editor: EditorRef }) {
  return (
    <div role="group" aria-label="Insert" className="insert-tools">
      <TextMenu editor={editor} compact />
      <AlignMenu editor={editor} compact />
      <MenuRoot>
        <Menu.Trigger className="icon" title="Insert block" aria-label="Insert block">
          <PlusSquare />
        </Menu.Trigger>
        <MenuPopup label="Insert block" align="end" finalFocus={false}>
          {insertBlocks.map(({ action, label, icon }) => (
            <Menu.Item key={action} onClick={() => editor.current?.insertBlock(action)}>
              <BlockIcon name={icon} />
              {label}
            </Menu.Item>
          ))}
        </MenuPopup>
      </MenuRoot>
    </div>
  )
}
