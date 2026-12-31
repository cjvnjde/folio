import type { Task } from '../api'
import { moment } from '../vault/dates'
import { noteName } from '../vault/paths'

/** A page without its ending, and a folder with a slash, which tells the two apart. */
export const targetName = (writes: string) => (/\.md$/i.test(writes) ? noteName(writes) : `${writes}/`)

/** Whether the task runs at its next time. */
export const active = (task: Task) => task.on && !task.paused && !task.problem

/** What the owner has to know about a task before anything else. */
export function concern({ problem, paused, last, on }: Task) {
  if (problem) return problem
  if (!on || !paused) return ''
  if (paused === 'changed')
    return 'Paused, because something other than you changed this automation. Check it before you continue.'
  if (paused === 'project')
    return 'Paused, because something other than you changed a project note that this automation follows. Check it before you continue.'
  if (paused === 'note')
    return 'Paused, because something other than you changed the instructions in the note that this automation writes to. Check them in its properties before you continue.'
  if (paused === 'skill')
    return 'Paused, because something other than you changed a skill that this automation can follow. Check your skills before you continue.'
  return `Paused after it failed several times. ${last?.text ?? ''}`.trim()
}

/** When a task runs next and when it last did, in one line. Its switch says whether it is on. */
export function status(task: Task) {
  const { running, next, last } = task
  if (running) return 'Running…'
  const parts = []
  if (next && active(task)) parts.push(`Next run ${moment(next)}`)
  if (last) parts.push(`${last.failed ? 'Failed' : 'Last run'} ${moment(last.at)}`)
  return parts.join(' · ')
}
