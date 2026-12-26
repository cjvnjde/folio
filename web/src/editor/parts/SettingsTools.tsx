import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Popover } from '@base-ui/react/popover'
import { ChevronDown, CodeXml, type LucideIcon } from 'lucide-react'
import { shortcutLetter } from '../../ui/shortcuts'
import { leaveText } from '../../ui/takeFocus'
import { Menu } from './ViewMenu'

// The toolbar of an open dynamic view and of an open chart: a type to choose, some menus,
// and the YAML.

export interface ToolActions<Settings> {
  change: (wanted: Partial<Settings>) => void
  toggleMarkdown: () => void
  leave: () => void
  revert: (forward: boolean) => void
}

interface Menus {
  open?: string
  setOpen: (name?: string) => void
  /** Whether there is a mistake in the YAML, or nothing that can be changed here. */
  fixed: boolean
}
const Context = createContext<Menus>({ setOpen: () => {}, fixed: true })

interface Props {
  label: string
  /** Whether the YAML shows above the block. */
  markdown: boolean
  fixed: boolean
  /** Why nothing can be changed here. */
  message: string
  actions: Omit<ToolActions<unknown>, 'change'>
  children: ReactNode
}

export function SettingsTools({ label, markdown, fixed, message, actions, children }: Props) {
  const [open, setOpen] = useState<string>()
  const group = useRef<HTMLDivElement>(null)
  // The Markdown has the focus when there is nothing to change here.
  const start = useEffectEvent(() => !fixed && leaveText(group.current))
  useEffect(() => void start(), [])

  function press(event: KeyboardEvent) {
    const { key, target } = event
    const letter = shortcutLetter(event)
    if (key === 'Escape' && !open) actions.leave()
    else if (
      (event.metaKey || event.ctrlKey) &&
      /^[zy]$/.test(letter) &&
      !(target instanceof HTMLInputElement && target.value)
    )
      actions.revert(event.shiftKey || letter === 'y')
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  const source = markdown ? 'Hide source' : 'Show source'
  return (
    <div
      ref={group}
      role="group"
      aria-label={label}
      className="edit-tools view-tools"
      tabIndex={-1}
      onKeyDown={press}
    >
      <div className="edit-row">
        <Context value={useMemo(() => ({ open, setOpen, fixed }), [open, fixed])}>{children}</Context>
        <hr />
        <button
          type="button"
          title={source}
          aria-label={source}
          aria-pressed={markdown}
          onClick={actions.toggleMarkdown}
        >
          <CodeXml />
        </button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  )
}

/** The buttons for the layout of a view or the type of a chart. */
export function Kinds<Kind extends string>({
  options,
  value,
  onChoose,
}: {
  options: readonly (readonly [Kind, string, LucideIcon])[]
  value?: Kind
  onChoose: (kind: Kind) => void
}) {
  const { fixed } = use(Context)
  return (
    <>
      {options.map(([kind, name, Icon]) => (
        <button
          key={kind}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={value === kind}
          disabled={fixed}
          onClick={() => onChoose(kind)}
        >
          <Icon />
        </button>
      ))}
      <hr />
    </>
  )
}

export function ToolMenu({
  name,
  label = name,
  children,
}: {
  name: string
  label?: ReactNode
  children: ReactNode
}) {
  const { open, setOpen, fixed } = use(Context)
  return (
    <Popover.Root open={open === name && !fixed} onOpenChange={(shown) => setOpen(shown ? name : undefined)}>
      <Popover.Trigger className="edit-menu has-name" disabled={fixed}>
        {label}
        <ChevronDown />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="folio-view-layer" align="start" sideOffset={9} collisionPadding={8}>
          <Menu name={name}>{children}</Menu>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
