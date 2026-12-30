import { Clock, Settings } from 'lucide-react'
import type { Task } from '../api'
import { gitStuck } from '../settings/useGitStatus'

// The buttons at the bottom of the sidebar that open a dialog of the app.

/** Leads to the scheduled tasks, once there are any. The dot is for those that do not run. */
export function ScheduledButton({ tasks, open }: { tasks: Task[]; open: () => void }) {
  if (!tasks.length) return null
  const paused = tasks.filter((task) => task.on && (task.paused || task.problem)).length
  const label = `Scheduled · ${paused ? `${paused} paused` : tasks.length}`
  return (
    <button className="icon" title={label} aria-label={label} onClick={open}>
      <Clock size={17} />
      {paused > 0 && <span className="attention" />}
    </button>
  )
}

/** Leads to the settings. The dot is for what the owner has to do there. */
export function SettingsButton({
  stuck,
  aiAttention,
  updated,
  open,
}: {
  /** Git needs the owner. */
  stuck?: boolean
  /** An AI provider or MCP server needs attention. */
  aiAttention?: boolean
  /** The server has a newer release than this page. */
  updated: boolean
  open: () => void
}) {
  const notices = [
    stuck && gitStuck,
    aiAttention && 'AI connection needs attention',
    updated && 'Update ready',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      className="fn-settings"
      title={notices || undefined}
      aria-label={notices ? `Settings · ${notices}` : 'Settings'}
      onClick={open}
    >
      <Settings size={16} />
      <span className="fn-label">Settings</span>
      {notices && <span className="attention" />}
    </button>
  )
}
