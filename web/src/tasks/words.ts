import type { Task } from '../api'
import { basename } from '../vault/paths'

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

/** A time as people say it, in the time zone of this device: "tomorrow at 8:00". */
export function moment(at: string, now = new Date()) {
  const date = new Date(at)
  const midnight = (day: Date) => new Date(day).setHours(0, 0, 0, 0)
  const days = Math.round((midnight(date) - midnight(now)) / 86_400_000)
  const near = ['yesterday', 'today', 'tomorrow'][days + 1]
  const day =
    near ??
    date.toLocaleDateString(undefined, {
      ...(Math.abs(days) < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric' }),
      year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    })
  return `${day} at ${clock.format(date)}`
}

/** A page without its ending, and a folder with a slash, which tells the two apart. */
export const targetName = (writes: string) =>
  /\.md$/i.test(writes) ? basename(writes).replace(/\.md$/i, '') : `${writes}/`

/** Whether the task runs at its next time. */
export const active = (task: Task) => task.on && !task.paused && !task.problem

/** What the owner has to know about a task before anything else. */
export function concern({ problem, paused, last, on }: Task) {
  if (problem) return problem
  if (!on || !paused) return ''
  if (paused === 'changed')
    return 'Paused, because something other than you changed this task. Check it before you continue.'
  return `Paused after it failed several times. ${last?.text ?? ''}`.trim()
}

/** How things stand with a task, in one line. */
export function status(task: Task) {
  const { running, next, last, on } = task
  if (running) return 'Running…'
  const parts = []
  if (!on) parts.push('Off')
  else if (next && active(task)) parts.push(`Next run ${moment(next)}`)
  if (last) parts.push(`${last.failed ? 'Failed' : 'Last run'} ${moment(last.at)}`)
  return parts.join(' · ')
}
