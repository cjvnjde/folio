import { useMemo, useState } from 'react'
import { Clock, LoaderCircle, Plus } from 'lucide-react'
import type { Entry, Task } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { notify } from '../ui/Toasts'
import { availableName, noteName } from '../vault/paths'
import { automationEntries, automationFolder } from '../vault/skills'
import { Progress, TaskSwitch, When } from './TaskStrip'
import type { Tasks } from './useTasks'
import { targetName } from './words'

/** Every automation: scheduled tasks and unscheduled drafts in Automations/. */
export function TaskList({
  tasks,
  vault,
  configured = true,
  open,
  onCreated,
  close,
}: {
  tasks: Tasks
  vault: Vault
  configured?: boolean
  open: (id: string) => void
  onCreated?: (entry: Entry) => void
  close: () => void
}) {
  const [creating, setCreating] = useState(false)
  const drafts = useMemo(() => {
    const scheduled = new Set(tasks.list.map(({ id }) => id))
    return automationEntries(vault.entries).filter(({ id }) => !scheduled.has(id))
  }, [tasks.list, vault.entries])

  async function create() {
    setCreating(true)
    try {
      const path = availableName(vault.entries, automationFolder(vault.entries), 'Untitled.md')
      const entry = await vault.create(path, 'note', '')
      close()
      if (onCreated) onCreated(entry)
      else open(entry.id)
    } catch (error) {
      notify(errorMessage(error))
    } finally {
      setCreating(false)
    }
  }

  const empty = !tasks.list.length && !drafts.length
  return (
    <Modal title="Automations" close={close} size="list">
      <div className="task-list">
        {!configured && <p role="status">Add an AI provider in Settings to run automations on a schedule.</p>}
        {empty && configured && (
          <p role="status">
            No automations yet. Create one here or ask the assistant to schedule something for you.
          </p>
        )}
        {tasks.list.map((task) => (
          <Row key={task.id} {...{ task, tasks, vault, open }} />
        ))}
        {drafts.map((entry) => (
          <div className="task-row" key={entry.id}>
            <Clock size={17} />
            <div className="task-about">
              <p>
                <button className="task-name" onClick={() => open(entry.id)}>
                  {noteName(entry.path)}
                </button>
              </p>
              {tasks.known && <p className="task-status">Not scheduled yet</p>}
            </div>
            <div className="task-actions">
              <button className="secondary" onClick={() => open(entry.id)}>
                Edit
              </button>
            </div>
          </div>
        ))}
      </div>
      <footer>
        <button className="primary" disabled={creating} onClick={() => void create()}>
          <Plus size={15} /> New automation
        </button>
      </footer>
    </Modal>
  )
}

function Row({
  task,
  tasks,
  vault,
  open,
}: {
  task: Task
  tasks: Tasks
  vault: Vault
  open: (id: string) => void
}) {
  // Turning on means to agree to what the automation says, so the owner has to see it when
  // it is new, or no longer what they agreed to.
  const look = task.on ? !!task.paused : !task.known || !!task.problem
  return (
    <div className="task-row">
      {task.running ? <LoaderCircle size={17} className="spinner" /> : <Clock size={17} />}
      <div className="task-about">
        <p>
          <button className="task-name" onClick={() => open(task.id)}>
            {noteName(task.path)}
          </button>
        </p>
        <p className="task-status">
          <When task={task} zone={tasks.zone} />
          {task.writes && ` · writes to ${targetName(task.writes)}`}
        </p>
        <Progress task={task} vault={vault} />
      </div>
      <div className="task-actions">
        {look ? (
          <button className="secondary" onClick={() => open(task.id)}>
            Review
          </button>
        ) : (
          <TaskSwitch task={task} tasks={tasks} />
        )}
      </div>
    </div>
  )
}
