import { Clock } from 'lucide-react'
import type { Vault } from '../sync/types'
import { basename } from '../vault/paths'
import { Reach, When } from './TaskStrip'
import { useTurnOn } from './TurnOn'
import type { Tasks } from './useTasks'
import { concern, status } from './words'
import './tasks.css'

/** Below an answer: the scheduled tasks that it wrote, for the owner to turn on. */
export function TaskCards({ paths, tasks, vault }: { paths: string[]; tasks: Tasks; vault: Vault }) {
  const { start, busy, dialog } = useTurnOn(tasks)
  return (
    <>
      {tasks.list
        .filter(({ path }) => paths.includes(path))
        .map((task) => {
          const waits = !task.on || !!task.paused
          return (
            <div key={task.id} className="task-card" role="group" aria-label="Scheduled task">
              <Clock size={16} />
              <div className="task-about">
                <p>
                  <a href={`/n/${encodeURIComponent(task.id)}`}>
                    {basename(task.path).replace(/\.md$/i, '')}
                  </a>
                </p>
                <p className="task-status">
                  <When task={task} zone={tasks.zone} />
                  <Reach task={task} vault={vault} />
                </p>
                {task.problem ? (
                  <p className="task-warning">{concern(task)}</p>
                ) : (
                  !waits && (
                    <p className="task-status" role="status">
                      {status(task)}
                    </p>
                  )
                )}
              </div>
              {waits && (
                <button className="primary" disabled={busy || !!task.problem} onClick={() => start(task)}>
                  Turn on
                </button>
              )}
            </div>
          )
        })}
      {dialog}
    </>
  )
}
