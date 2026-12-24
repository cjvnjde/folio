import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { statusOf, syncGit, type GitStatus } from '../api'
import './git-settings.css'

const about = {
  local: 'Folio records your notes in a Git repository on the server.',
  backup: 'Folio copies your notes to this repository. It does not take over changes from there.',
  'two-way': 'Folio syncs your notes with this repository, in both directions.',
}

function Moment({ at }: { at: string }) {
  if (!at) return <span>Never</span>
  const text = new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  return <time dateTime={at}>{text}</time>
}

// Notes first. The files with comments and IDs would hide them.
function sorted(paths: string[]) {
  const own = (path: string) => path.startsWith('.workspace/')
  return [...paths.filter((path) => !own(path)), ...paths.filter(own)]
}

export function GitSettings({
  status,
  stuck,
  show,
  refresh,
}: {
  status: GitStatus
  /** The owner probably came for this. */
  stuck: boolean
  show: (status: GitStatus) => void
  refresh: () => Promise<void>
}) {
  const [asking, setAsking] = useState(false)
  const [notice, setNotice] = useState('')
  const { mode, remote, remoteBranch, needsConfirm, preview, leftOut, error } = status
  const local = mode === 'local'
  const busy = asking || status.busy
  const repository = remote.replace(/^https:\/\//, '').replace(/\.git$/, '')

  const sync = async (confirm: boolean) => {
    setAsking(true)
    setNotice('')
    try {
      const next = await syncGit(confirm)
      show(next)
      if (confirm && next.needsConfirm) setNotice('Your notes changed meanwhile. Look at the list again.')
    } catch (failure) {
      // The status tells what went wrong with Git.
      if (statusOf(failure) !== 409) setNotice((failure as Error).message)
      await refresh()
    } finally {
      setAsking(false)
    }
  }

  // The list has to include what was written last, or the owner would allow another one.
  const complete = useEffectEvent(() => {
    if (needsConfirm && status.pending && !busy) void sync(false)
  })
  const section = useRef<HTMLElement>(null)
  const arrive = useEffectEvent(() => {
    if (stuck) section.current?.scrollIntoView({ block: 'start' })
  })
  useEffect(() => {
    arrive()
    complete()
  }, [])

  return (
    <section ref={section} className="facts git-settings">
      <h3>Git</h3>
      <small>{about[mode]}</small>
      {repository && (
        <div>
          Repository{' '}
          <span>
            {repository} · {remoteBranch}
          </span>
        </div>
      )}
      <div>
        {local ? 'Last record' : 'Last sync'}{' '}
        <Moment at={local ? status.lastCheckpoint : status.lastSuccess} />
      </div>
      {error && (
        <p role="alert">
          {error[0].toUpperCase() + error.slice(1)}.
          <small>
            Since <Moment at={status.errorSince} />. Your notes still save.
          </small>
        </p>
      )}
      {needsConfirm && (
        <>
          <p>
            Nothing has left the server yet. The first push sends these {preview.length} files with their
            earlier records, also of notes that you deleted since:
          </p>
          <pre tabIndex={0} aria-label="Files of the first push">
            {sorted(preview).join('\n')}
          </pre>
        </>
      )}
      {leftOut.length > 0 && (
        <>
          <p>Left out, because of the name or a Git ignore rule:</p>
          <pre tabIndex={0} aria-label="Left out">
            {leftOut.join('\n')}
          </pre>
        </>
      )}
      {needsConfirm ? (
        <button className="primary" disabled={busy} onClick={() => void sync(true)}>
          {busy ? 'Syncing…' : 'Allow the first push'}
        </button>
      ) : (
        <button className="secondary" disabled={busy} onClick={() => void sync(false)}>
          {local ? (busy ? 'Recording…' : 'Record now') : busy ? 'Syncing…' : 'Sync now'}
        </button>
      )}
      {notice && <small role="alert">{notice}</small>}
    </section>
  )
}
