import { Menu } from '@base-ui/react/menu'
import {
  ArrowDownAZ,
  Check,
  ChevronsDownUp,
  ClockArrowDown,
  Crosshair,
  Ellipsis,
  FolderPlus,
} from 'lucide-react'
import { MenuPopup, MenuRoot } from '../ui/MenuPopup'
import type { Sort } from './tree'

const sorts = [
  { value: 'name', label: 'Sort by name', Icon: ArrowDownAZ },
  { value: 'edited', label: 'Sort by last edit', Icon: ClockArrowDown },
] satisfies { value: Sort; label: string; Icon: unknown }[]

/** What can be done with the whole file tree. */
export function TreeMenu({
  sort,
  onSort,
  newFolder,
  reveal,
  collapse,
}: {
  sort: Sort
  onSort: (sort: Sort) => void
  newFolder: () => void
  /** Shows the row of the file that is open. */
  reveal?: () => void
  collapse: () => void
}) {
  return (
    <MenuRoot>
      <Menu.Trigger className="icon" title="File options" aria-label="File options">
        <Ellipsis size={16} />
      </Menu.Trigger>
      <MenuPopup label="File options" align="end">
        <Menu.Item onClick={newFolder}>
          <FolderPlus size={16} /> New folder
        </Menu.Item>
        {reveal && (
          <Menu.Item onClick={reveal}>
            <Crosshair size={16} /> Reveal active file
          </Menu.Item>
        )}
        <Menu.Separator />
        <Menu.RadioGroup value={sort} onValueChange={onSort}>
          {sorts.map(({ value, label, Icon }) => (
            <Menu.RadioItem key={value} value={value} closeOnClick>
              <Icon size={16} /> {label}
              <Menu.RadioItemIndicator>
                <Check />
              </Menu.RadioItemIndicator>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
        <Menu.Separator />
        <Menu.Item onClick={collapse}>
          <ChevronsDownUp size={16} /> Collapse all
        </Menu.Item>
      </MenuPopup>
    </MenuRoot>
  )
}
