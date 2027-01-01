import { useEffect, useEffectEvent, useState } from 'react'
import { getTaskTools, type ServerTool, type Task, type TaskTools } from '../api'
import { errorMessage } from '../lib/errors'
import { Modal } from '../ui/Modal'
import { notify } from '../ui/Toasts'
import type { Tasks } from './useTasks'

const same = (a: ServerTool, b: ServerTool) => a.server === b.server && a.tool === b.tool

/**
 * The way to turn a task on. If the owner wants to be asked, one that uses MCP servers
 * first asks which of their tools may change something, because nobody can be asked
 * during a run.
 */
export function useTurnOn(tasks: Tasks) {
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<Task>()
  const turnOn = (task: Task, allow: ServerTool[] = []) => {
    setBusy(true)
    return tasks
      .turnOn(task, allow)
      .catch((error) => notify(errorMessage(error)))
      .finally(() => setBusy(false))
  }
  return {
    busy: busy || !!asking,
    start: (task: Task) => {
      if (!task.servers?.length) void turnOn(task)
      else if (tasks.askFirst) setAsking(task)
      // What they allowed before counts again when they want to be asked again.
      else
        void turnOn(
          task,
          task.allow?.filter(({ server }) => task.servers!.includes(server)),
        )
    },
    dialog: asking && (
      <AllowTools
        task={asking}
        close={() => setAsking(undefined)}
        done={(allow) => {
          setAsking(undefined)
          void turnOn(asking, allow)
        }}
      />
    ),
  }
}

function AllowTools({
  task,
  close,
  done,
}: {
  task: Task
  close: () => void
  done: (allow: ServerTool[]) => void
}) {
  const [offer, setOffer] = useState<TaskTools>()
  const [error, setError] = useState('')
  const [tries, setTries] = useState(0)
  const [allow, setAllow] = useState(task.allow ?? [])
  const finish = useEffectEvent(done)
  useEffect(() => {
    setError('')
    const controller = new AbortController()
    getTaskTools(task.id, controller.signal).then(
      (offer) => {
        if (controller.signal.aborted) return
        // Nothing to decide: everything that these servers offer only reads.
        if (!offer.tools.length && !offer.problems) finish([])
        else setOffer(offer)
      },
      (reason) => {
        if (!controller.signal.aborted) setError(errorMessage(reason))
      },
    )
    return () => controller.abort()
  }, [task.id, tries])
  if (!offer && !error)
    return (
      <Modal title="Turn on" close={close} waits>
        <p role="status">Asking {task.servers?.join(', ')} what it can do…</p>
      </Modal>
    )
  const problems = Object.entries(offer?.problems ?? {})
  return (
    <Modal title="Turn on" close={close}>
      {error && <p role="alert">{error}</p>}
      {problems.map(([server, problem]) => (
        <p key={server} role="alert">
          {server} can’t be used now: {problem}.
        </p>
      ))}
      {!!offer?.tools.length && (
        <>
          <p>
            Nobody can be asked during a run. Tools that only read always work. Choose which of the others
            this automation may use without asking you:
          </p>
          <ul className="task-tools">
            {offer.tools.map((tool) => (
              <li key={`${tool.server} ${tool.tool}`}>
                <label>
                  <input
                    type="checkbox"
                    checked={allow.some((allowed) => same(allowed, tool))}
                    onChange={(event) =>
                      setAllow(
                        event.target.checked
                          ? [...allow, tool]
                          : allow.filter((allowed) => !same(allowed, tool)),
                      )
                    }
                  />
                  <span>
                    <strong>{tool.tool}</strong> <small>{tool.server}</small>
                    {tool.description && <span>{tool.description}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      <footer>
        {offer ? (
          <button
            className="primary"
            data-focus
            // A tool that is gone, or no longer needs to be asked about, is not agreed to.
            onClick={() => done(offer.tools.filter((tool) => allow.some((allowed) => same(allowed, tool))))}
          >
            Turn on
          </button>
        ) : (
          <button className="primary" onClick={() => setTries(tries + 1)}>
            Try again
          </button>
        )}
      </footer>
    </Modal>
  )
}
