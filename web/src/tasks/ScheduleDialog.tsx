import { useId, useMemo, useState } from 'react'
import { Autocomplete } from '@base-ui/react/autocomplete'
import type { Task } from '../api'
import type { EditorRef } from '../editor/types'
import { errorMessage } from '../lib/errors'
import { properties, propertyPatches, type Field } from '../markdown/properties'
import type { Vault } from '../sync/types'
import { BackCloses } from '../ui/BackCloses'
import { Modal } from '../ui/Modal'
import { Select } from '../ui/Select'
import { promptNotes } from '../vault/noteFolders'
import {
  dates,
  intervals,
  readSchedule,
  weekdays,
  writeSchedule,
  type Rhythm,
  type Schedule,
} from './schedule'
import { explainTarget, readTarget, targets, writeTarget } from './target'
import type { Tasks } from './useTasks'

const rhythms: { value: Rhythm; label: string }[] = [
  { value: 'daily', label: 'Every day' },
  { value: 'workdays', label: 'Every weekday' },
  { value: 'weekly', label: 'On certain days' },
  { value: 'monthly', label: 'Once a month' },
  { value: 'often', label: 'Several times a day' },
  { value: 'words', label: 'In words' },
]

/** The open prompt, and what a schedule can choose from. */
export interface ScheduleOptions {
  id: string
  /** Its name, which a new page for its results starts with. */
  name: string
  vault: Vault
  editor: EditorRef
  /** The names of the MCP servers that are set up. */
  servers: string[]
}

/** Puts the schedule into the properties of the open note, and leaves the others alone. */
export function writeProperties(
  text: string,
  { schedule, writes, servers }: { schedule: string; writes: string; servers: string[] },
) {
  const fields: Field[] = properties(text).fields.map(({ name, type, value }) => ({ name, type, value }))
  function put(name: string, type: Field['type'], value: string) {
    const at = fields.findIndex((field) => field.name === name)
    if (at < 0) {
      if (value) fields.push({ name, type, value })
    } else if (!value) fields.splice(at, 1)
    else if (fields[at].value !== value) fields[at] = { name, type, value }
  }
  put('schedule', 'Text', schedule)
  put('writes', 'Text', writes)
  put('servers', 'List', servers.join(', '))
  return propertyPatches(text, fields)
}

export function ScheduleDialog({
  id,
  name,
  vault,
  editor,
  servers,
  task,
  tasks,
  close,
  turnOn,
}: ScheduleOptions & {
  task?: Task
  tasks: Tasks
  close: () => void
  turnOn: (task: Task) => void
}) {
  const [schedule, setSchedule] = useState(() => readSchedule(task?.when ?? task?.schedule ?? ''))
  const [target, setTarget] = useState(() => (task?.writes ? writeTarget(task.writes) : name))
  const [chosen, setChosen] = useState(task?.servers ?? [])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const change = (next: Partial<Schedule>) => {
    setError('')
    setSchedule({ ...schedule, ...next })
  }
  const { rhythm } = schedule
  const sentence = writeSchedule(schedule)
  const writes = readTarget(target, vault.entries)
  const complete = !!sentence && !!writes && !promptNotes.has(writes + '/')
  // A server that isn't set up any more stays in sight until the owner takes it out.
  const offered = [...new Set([...servers, ...(task?.servers ?? [])])]

  const running = !!task?.on && !task.paused
  async function save(on: boolean) {
    setBusy(true)
    setError('')
    try {
      const text = editor.current!.getText()
      const patches = writeProperties(text, { schedule: sentence, writes, servers: chosen })
      if (patches.length && !editor.current!.revise(text, patches))
        throw new Error('The page changed. Try again.')
      await vault.flush()
      await vault.sync()
      const saved = (await tasks.refresh())?.tasks.find((item) => item.id === id)
      if (saved && !saved.when) {
        setError(saved.problem ?? '')
        return
      }
      close()
      const more = chosen.some((server) => !task?.servers?.includes(server))
      if (saved && !saved.problem && (on || (running && more))) turnOn(saved)
      // It can have been on before somebody took its schedule out.
      else if (saved?.on && !task) await tasks.turnOff(saved)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Schedule" close={close}>
      <form
        className="task-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (complete && !busy) void save(!running)
        }}
      >
        <div className="task-when">
          <label>
            Runs
            <Select
              data-focus
              value={rhythm}
              options={rhythms}
              onChange={(next) =>
                change({ rhythm: next, words: next === 'words' ? sentence : schedule.words })
              }
            />
          </label>
          {rhythm === 'monthly' && (
            <label>
              On the
              <Select value={schedule.date} options={dates} onChange={(date) => change({ date })} />
            </label>
          )}
          {rhythm === 'often' && (
            <label>
              Every
              <Select value={schedule.every} options={intervals} onChange={(every) => change({ every })} />
            </label>
          )}
          {rhythm !== 'often' && rhythm !== 'words' && (
            <label>
              At{tasks.zone && ` (${tasks.zone})`}
              <input
                type="time"
                value={schedule.time}
                onChange={(event) => change({ time: event.target.value })}
              />
            </label>
          )}
        </div>
        {rhythm === 'weekly' && (
          <fieldset className="task-days">
            <legend className="sr-only">Days</legend>
            {weekdays.map((day) => (
              <label key={day}>
                <input
                  type="checkbox"
                  className="sr-only"
                  aria-label={day}
                  checked={schedule.days.includes(day)}
                  onChange={(event) =>
                    change({
                      days: event.target.checked
                        ? [...schedule.days, day]
                        : schedule.days.filter((other) => other !== day),
                    })
                  }
                />
                <span aria-hidden>{day.slice(0, 2)}</span>
              </label>
            ))}
          </fieldset>
        )}
        {rhythm === 'words' && (
          <label>
            In English{tasks.zone && `, for the time in ${tasks.zone}`}
            <input
              value={schedule.words}
              placeholder="every Monday at 9:00 and 17:00"
              onChange={(event) => change({ words: event.target.value })}
            />
          </label>
        )}
        <TargetField value={target} vault={vault} onChange={setTarget} />
        {!!offered.length && (
          <fieldset className="task-servers">
            <legend>May use</legend>
            {offered.map((server) => (
              <label key={server}>
                <input
                  type="checkbox"
                  checked={chosen.includes(server)}
                  onChange={(event) =>
                    setChosen(
                      event.target.checked ? [...chosen, server] : chosen.filter((other) => other !== server),
                    )
                  }
                />
                {server}
              </label>
            ))}
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          {!running && (
            <button type="button" disabled={!complete || busy} onClick={() => void save(false)}>
              Save
            </button>
          )}
          <button className="primary" disabled={!complete || busy}>
            {running ? 'Save' : 'Save and turn on'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

/** Asks for a page or folder, which doesn't have to be there yet. */
function TargetField({
  value,
  vault: { entries },
  onChange,
}: {
  value: string
  vault: Vault
  onChange: (value: string) => void
}) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)
  const items = useMemo(() => targets(entries), [entries])
  const hint = useId()
  return (
    // The list opens inside of the dialog, which covers everything else.
    <div className="task-target" ref={(field) => setHost(field?.closest('dialog') ?? null)}>
      <Autocomplete.Root
        items={items}
        value={value}
        onValueChange={onChange}
        open={open}
        onOpenChange={setOpen}
        limit={30}
      >
        <label>
          Writes to
          <Autocomplete.Input
            aria-describedby={hint}
            placeholder="A page, or a folder with a / at its end"
            spellCheck={false}
            onKeyDown={(event) => {
              // Escape closes the list, not the dialog around it.
              if (event.key === 'Escape' && open) event.stopPropagation()
            }}
          />
        </label>
        <Autocomplete.Portal container={host ?? undefined} className="contents">
          <Autocomplete.Positioner
            className="z-50"
            positionMethod="fixed"
            align="start"
            sideOffset={5}
            collisionPadding={8}
          >
            <Autocomplete.Popup className="menu task-targets">
              <Autocomplete.List>
                {(path: string) => (
                  <Autocomplete.Item key={path} value={path}>
                    {path}
                  </Autocomplete.Item>
                )}
              </Autocomplete.List>
              {open && <BackCloses />}
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      </Autocomplete.Root>
      <small id={hint}>{explainTarget(readTarget(value, entries), entries)}</small>
    </div>
  )
}
