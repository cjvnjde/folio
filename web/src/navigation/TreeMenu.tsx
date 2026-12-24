import { Menu } from '@base-ui/react/menu'
import { ArrowDownAZ, Check, ChevronsDownUp, ClockArrowDown, Ellipsis } from 'lucide-react'
import { MenuPopup } from '../ui/MenuPopup'
import type { Sort } from './tree'

const sorts = [
  { value: 'name', label: 'Sort by name', Icon: ArrowDownAZ },
  { value: 'edited', label: 'Sort by last edit', Icon: ClockArrowDown },
] satisfies { value: Sort; label: string; Icon: unknown }[]

/** What can be done with the whole file tree. */
export function TreeMenu({
  sort,
  onSort,
  collapse,
}: {
  sort: Sort
  onSort: (sort: Sort) => void
  collapse: () => void
}) {
  return (
    <Menu.Root>
      <Menu.Trigger className="icon" title="File options" aria-label="File options">
        <Ellipsis size={16} />
      </Menu.Trigger>
      <MenuPopup label="File options" align="end">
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
    </Menu.Root>
  )
}
