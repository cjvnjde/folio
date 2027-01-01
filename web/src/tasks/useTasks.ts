import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getTasks, runTask, switchTask, type ServerTool, type Task, type TaskList } from '../api'
import { sha256 } from '../lib/sha256'
import type { Vault } from '../sync/types'
import { automationNotes } from '../vault/noteFolders'

/** The scheduled tasks of the vault, as the server knows them. */
export interface Tasks {
  list: Task[]
  /** Whether the server has said which ones there are. */
  known: boolean
  /** The name of the server's time zone, if its clock differs from the one here. */
  zone: string
  /** Whether the owner wants to agree to what may change something elsewhere. */
  askFirst: boolean
  /** Asks the server again, for example after a new schedule. */
  refresh: () => Promise<TaskList | undefined>
  /** The owner agrees to the task as they see it, and it runs from now on. */
  turnOn: (task: Task, allow: ServerTool[]) => Promise<void>
  turnOff: (task: Task) => Promise<void>
  run: (task: Task) => Promise<void>
}

const none: Task[] = []

/** The minutes between a clock and UTC, from a time such as 2026-03-01T08:00:00+01:00. */
function offset(time: string) {
  const [, sign, hours, minutes] = /([+-])(\d\d):(\d\d)$/.exec(time) ?? []
  return sign ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0
}

export function useTasks(vault: Vault, configured: boolean): Tasks {
  const { entries, online, expired, watch, flush, sync, read } = vault
  const [known, setKnown] = useState<TaskList>()
  // What the server says last counts, however long an answer before it takes.
  const turn = useRef(0)
  const refresh = useCallback(async () => {
    const mine = ++turn.current
    const list = await getTasks()
    if (mine === turn.current) setKnown(list)
    return list
  }, [])

  // The server reads the automations from their notes, so every new version of one counts.
  const notes = useMemo(
    () =>
      automationNotes
        .notes(entries)
        .map(({ path, hash }) => path + hash)
        .join('\n'),
    [entries],
  )
  const possible = configured && online && !expired
  useEffect(() => {
    if (!possible) return
    // The list of before stays until the server can be asked again.
    const ask = () => void refresh().catch(() => {})
    ask()
    return watch('tasks', ask)
  }, [possible, notes, refresh, watch])

  return useMemo(() => {
    const now = known?.now
    const change = async (work: () => Promise<unknown>) => {
      try {
        await work()
      } finally {
        await refresh().catch(() => {})
      }
    }
    return {
      list: (configured && known?.tasks) || none,
      known: configured && !!known,
      zone: now && offset(now) !== -new Date(now).getTimezoneOffset() ? known.zone : '',
      askFirst: !!known?.askFirst,
      refresh,
      turnOn: ({ id }, allow) =>
        change(async () => {
          await flush()
          const seen = await read(id)
          await sync()
          const { text } = await read(id)
          // What arrived just now is nothing that they agreed to.
          if (text !== seen.text)
            throw new Error('This automation just changed. Look at it again before you turn it on.')
          await switchTask(id, { on: true, hash: await sha256(text), allow })
        }),
      turnOff: ({ id }) => change(() => switchTask(id, { on: false })),
      run: ({ id }) => change(() => runTask(id)),
    }
  }, [known, configured, refresh, flush, sync, read])
}
