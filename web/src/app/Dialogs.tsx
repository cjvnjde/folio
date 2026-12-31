import type { ComponentProps } from 'react'
import type { ChatInfo, Entry } from '../api'
import { DeleteChat } from '../chats/DeleteChat'
import { Versions } from '../history/Versions'
import type { AreaName } from '../settings/settingsSearch'
import { Settings } from '../settings/Settings'
import type { Vault } from '../sync/types'
import { TaskList } from '../tasks/TaskList'
import type { Tasks } from '../tasks/useTasks'
import { LinkDialog } from './LinkDialog'
import { SkillList } from './SkillList'
import type { LinkTarget, OpenOptions } from './usePageNavigation'

/** A dialog of the app and what it is about. The sidebar and the page have others of their own. */
export type Dialog =
  | { type: 'history' }
  | { type: 'settings'; area?: AreaName; section?: string }
  | { type: 'skills' }
  | { type: 'tasks' }
  | { type: 'delete-chat'; chat: ChatInfo }
  | { type: 'link'; target: LinkTarget }

/** The dialog that is open, if there is one. */
export function Dialogs({
  dialog,
  close,
  settings,
  vault,
  tasks,
  item,
  dark,
  open,
  onCreated,
  onLink,
  onTag,
  removeChat,
  onSignOut,
}: {
  dialog: Dialog | null
  close: () => void
  settings: Omit<
    ComponentProps<typeof Settings>,
    'start' | 'section' | 'sync' | 'onSignOut' | 'onModels' | 'close'
  >
  vault: Vault
  tasks: Tasks
  /** The file of the open page. */
  item?: Entry
  dark: boolean
  open: (id: string, options?: OpenOptions) => Promise<boolean>
  onCreated: (entry: Entry) => void
  removeChat: (chat: ChatInfo) => Promise<void>
  onSignOut: () => Promise<void> | void
} & Pick<ComponentProps<typeof Versions>, 'onLink' | 'onTag'>) {
  switch (dialog?.type) {
    case undefined:
      return null
    case 'settings':
      return (
        <Settings
          {...settings}
          start={dialog.area}
          section={dialog.section}
          sync={vault}
          onSignOut={onSignOut}
          onModels={vault.setAI}
          close={close}
        />
      )
    case 'skills':
      return (
        <SkillList
          vault={vault}
          open={(id) => {
            close()
            void open(id)
          }}
          onCreated={onCreated}
          close={close}
        />
      )
    case 'tasks':
      return (
        <TaskList
          tasks={tasks}
          vault={vault}
          configured={settings.session.ai.configured}
          open={(id) => {
            close()
            void open(id)
          }}
          onCreated={onCreated}
          close={close}
        />
      )
    case 'delete-chat':
      return <DeleteChat chat={dialog.chat} remove={removeChat} close={close} />
    case 'link':
      return <LinkDialog target={dialog.target} vault={vault} open={open} close={close} />
    case 'history':
      return (
        item && (
          <Versions
            key={item.id}
            item={item}
            vault={vault}
            close={close}
            dark={dark}
            onLink={onLink}
            onTag={onTag}
          />
        )
      )
  }
}
