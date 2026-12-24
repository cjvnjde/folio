import { useState } from 'react'
import { Clock, LoaderCircle, Pencil, Play } from 'lucide-react'
import type { Task } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import { ScheduleDialog, type ScheduleOptions } from './ScheduleDialog'
import { useTurnOn } from './TurnOn'
import type { Tasks } from './useTasks'
import { active, concern, status, targetName } from './words'
import './tasks.css'

/** The page or folder that a task writes to, as a link once it is there. */
function Target({ task, vault }: { task: Task; vault: Vault }) {
  const page = vault.at(task.writes)
  const name = targetName(task.writes)
  if (page?.kind !== 'note') return <span title={task.writes}>{name}</span>
  return (
    <a href={`/n/${encodeURIComponent(page.id)}`} title={task.writes}>
      {name}
    </a>
  )
}

/** When a task runs, with the time zone if it isn't the one of this device. */
export function When({ task, zone }: { task: Task; zone: string }) {
  return (
    <>
      {task.when ?? task.schedule}
      {zone && task.when?.includes(' at ') && ` (${zone})`}
    </>
  )
}

/** What a task writes to and may use, after when it runs. */
export function Reach({ task, vault }: { task: Task; vault: Vault }) {
  return (
    <>
      {task.writes && (
        <>
          {' · writes to '}
          <Target task={task} vault={vault} />
        </>
      )}
      {!!task.servers?.length && ` · may use ${task.servers.join(', ')}`}
    </>
  )
}

/** What the owner has to know about a task, when it runs next, and how the last run went. */
export function Progress({ task }: { task: Task }) {
  const warning = concern(task)
  const { last, running } = task
  const used = [...new Set((last?.calls ?? []).map((call) => call.server))]
  return (
    <>
      {warning && <p className="task-warning">{warning}</p>}
      <p className="task-status" role="status">
        {status(task)}
      </p>
      {last && !warning && !running && (
        <p className={last.failed ? 'task-warning' : 'task-result'} title={last.text}>
          {last.text}
          {!!used.length && <small> Used {used.join(', ')}.</small>}
        </p>
      )}
    </>
  )
}

/** The switch of a task, or the way out of a pause. */
export function TaskSwitch({ task, tasks }: { task: Task; tasks: Tasks }) {
  const { start, busy, dialog } = useTurnOn(tasks)
  const [stopping, setStopping] = useState(false)
  function stop() {
    setStopping(true)
    tasks
      .turnOff(task)
      .catch((error) => notify(errorMessage(error)))
      .finally(() => setStopping(false))
  }
  const waiting = busy || stopping
  return (
    <>
      {task.on && task.paused ? (
        <>
          <button disabled={waiting} onClick={stop}>
            Turn off
          </button>
          <button className="secondary" disabled={waiting || !!task.problem} onClick={() => start(task)}>
            Continue
          </button>
        </>
      ) : (
        <input
          type="checkbox"
          role="switch"
          aria-label="Run on schedule"
          title={task.on ? 'Turn off' : 'Turn on'}
          checked={task.on}
          disabled={waiting || (!task.on && !!task.problem)}
          onChange={() => (task.on ? stop() : start(task))}
        />
      )}
      {dialog}
    </>
  )
}

/**
 * Above the text of a scheduled prompt: when it runs, what it writes to, and how it went.
 * Without a task there is only the dialog that makes one.
 */
export function PageSchedule({
  task,
  tasks,
  editing,
  setEditing,
  ...options
}: ScheduleOptions & {
  task?: Task
  tasks: Tasks
  editing: boolean
  setEditing: (editing: boolean) => void
}) {
  const { start, dialog } = useTurnOn(tasks)
  return (
    <>
      {task && <TaskStrip task={task} tasks={tasks} vault={options.vault} edit={() => setEditing(true)} />}
      {editing && (
        <ScheduleDialog {...options} {...{ task, tasks }} close={() => setEditing(false)} turnOn={start} />
      )}
      {dialog}
    </>
  )
}

function TaskStrip({
  task,
  tasks,
  vault,
  edit,
}: {
  task: Task
  tasks: Tasks
  vault: Vault
  edit: () => void
}) {
  const { running } = task
  return (
    <section className="task-strip" aria-label="Schedule">
      {running ? <LoaderCircle size={17} className="task-running" /> : <Clock size={17} />}
      <div className="task-about">
        <p>
          <strong>
            <When task={task} zone={tasks.zone} />
          </strong>
          <Reach task={task} vault={vault} />
        </p>
        <Progress task={task} />
      </div>
      <div className="task-actions">
        <button className="icon" title="Edit schedule" aria-label="Edit schedule" onClick={edit}>
          <Pencil size={15} />
        </button>
        {active(task) && (
          <button
            disabled={running}
            onClick={() => void tasks.run(task).catch((error) => notify(errorMessage(error)))}
          >
            <Play size={14} /> Run now
          </button>
        )}
        <TaskSwitch task={task} tasks={tasks} />
      </div>
    </section>
  )
}
