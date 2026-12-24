import { Clock, LoaderCircle } from 'lucide-react'
import type { Task } from '../api'
import { Modal } from '../ui/Modal'
import { noteName } from '../vault/paths'
import { Progress, TaskSwitch, When } from './TaskStrip'
import type { Tasks } from './useTasks'
import { targetName } from './words'

/** Every scheduled task: when it runs, how the last run went, and a switch. */
export function TaskList({
  tasks,
  open,
  close,
}: {
  tasks: Tasks
  open: (id: string) => void
  close: () => void
}) {
  return (
    <Modal title="Scheduled" close={close} size="list">
      <div className="task-list">
        {!tasks.list.length && <p role="status">Nothing is scheduled any more.</p>}
        {tasks.list.map((task) => (
          <Row key={task.id} {...{ task, tasks, open }} />
        ))}
      </div>
    </Modal>
  )
}

function Row({ task, tasks, open }: { task: Task; tasks: Tasks; open: (id: string) => void }) {
  // Turning on means to agree to what the prompt says, so the owner has to see it when
  // it is new, or no longer what they agreed to.
  const look = task.on ? !!task.paused : !task.known || !!task.problem
  return (
    <div className="task-row">
      {task.running ? <LoaderCircle size={17} className="task-running" /> : <Clock size={17} />}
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
        <Progress task={task} />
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
