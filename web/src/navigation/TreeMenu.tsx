import { Menu } from '@base-ui/react/menu'
import {
  ArrowDownAZ,
  Check,
  ChevronsDownUp,
  ClockArrowDown,
  Crosshair,
  Ellipsis,
  Eye,
  FolderPlus,
  House,
} from 'lucide-react'
import { MenuChoice, MenuPopup, MenuRoot } from '../ui/MenuPopup'
import type { Sort } from './tree'

const sorts = [
  { value: 'name', label: 'Sort by name', Icon: ArrowDownAZ },
  { value: 'edited', label: 'Sort by last edit', Icon: ClockArrowDown },
] satisfies { value: Sort; label: string; Icon: unknown }[]

/** What can be done with the whole file tree. */
export function TreeMenu({
  sort,
  onSort,
  showsHidden,
  showHidden,
  newFolder,
  reveal,
  exitFocus,
  collapse,
}: {
  sort: Sort
  onSort: (sort: Sort) => void
  showsHidden: boolean
  showHidden: (show: boolean) => void
  newFolder: () => void
  /** Shows the row of the file that is open. */
  reveal?: () => void
  /** Returns to the full vault when focused on a folder. */
  exitFocus?: () => void
  collapse: () => void
}) {
  return (
    <MenuRoot>
      <Menu.Trigger
        className={showsHidden ? 'icon is-filtered' : 'icon'}
        title="File options"
        aria-label="File options"
      >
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
        {exitFocus && (
          <Menu.Item onClick={exitFocus}>
            <House size={16} /> Show all files
          </Menu.Item>
        )}
        <Menu.Separator />
        <Menu.RadioGroup value={sort} onValueChange={onSort}>
          {sorts.map(({ value, label, Icon }) => (
            <MenuChoice key={value} value={value}>
              <Icon size={16} /> {label}
            </MenuChoice>
          ))}
        </Menu.RadioGroup>
        <Menu.Separator />
        <Menu.CheckboxItem checked={showsHidden} onCheckedChange={showHidden} closeOnClick>
          <Eye size={16} /> Show hidden
          <Menu.CheckboxItemIndicator>
            <Check />
          </Menu.CheckboxItemIndicator>
        </Menu.CheckboxItem>
        <Menu.Separator />
        <Menu.Item onClick={collapse}>
          <ChevronsDownUp size={16} /> Collapse all
        </Menu.Item>
      </MenuPopup>
    </MenuRoot>
  )
}
