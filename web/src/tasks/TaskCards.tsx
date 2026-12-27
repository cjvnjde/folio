import { Clock } from 'lucide-react'
import type { Vault } from '../sync/types'
import { addressOf } from '../vault/address'
import { noteName } from '../vault/paths'
import { Reach, When } from './TaskStrip'
import { useTurnOn } from './TurnOn'
import type { Tasks } from './useTasks'
import { concern, status } from './words'
import './tasks.css'

/** Below an answer: the scheduled tasks that it wrote, for the owner to turn on. */
export function TaskCards({
  paths,
  tasks,
  vault,
  open,
}: {
  paths: string[]
  tasks: Tasks
  vault: Vault
  /** Opens the prompt at a path. */
  open: (path: string) => void
}) {
  const { start, busy, dialog } = useTurnOn(tasks)
  return (
    <>
      {tasks.list
        .filter(({ path }) => paths.includes(path))
        .map((task) => {
          const matter = concern(task)
          return (
            <div key={task.id} className="task-card" role="group" aria-label="Scheduled task">
              <Clock size={16} />
              <div className="task-about">
                <p>
                  <a href={addressOf(task.id)}>{noteName(task.path)}</a>
                </p>
                <p className="task-status">
                  <When task={task} zone={tasks.zone} />
                  <Reach task={task} vault={vault} />
                </p>
                {matter ? (
                  <p className="task-warning">{matter}</p>
                ) : (
                  task.on && (
                    <p className="task-status" role="status">
                      {status(task)}
                    </p>
                  )
                )}
              </div>
              {!task.on ? (
                <button className="primary" disabled={busy || !!task.problem} onClick={() => start(task)}>
                  Turn on
                </button>
              ) : (
                // The owner has to see what changed before the task goes on.
                !!task.paused && (
                  <button className="secondary" onClick={() => open(task.path)}>
                    Review
                  </button>
                )
              )}
            </div>
          )
        })}
      {dialog}
    </>
  )
}
