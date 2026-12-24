import { useCallback, useEffect, useRef, useState } from 'react'
import { getGitStatus, type GitStatus } from '../api'

const minute = 60_000

/** What the dot at the settings means. */
export const gitStuck = 'Git needs your attention'

/** Whether Git needs the owner. Most problems with a connection are gone within an hour. */
function stuck({ needsConfirm, error, errorSince }: GitStatus) {
  return needsConfirm || (!!error && Date.now() - Date.parse(errorSince) > 60 * minute)
}

/** How the records in Git are going. Asks more often while someone looks at them. */
export function useGitStatus(shown: boolean) {
  const [git, setGit] = useState<{ status: GitStatus; stuck: boolean }>()
  const asked = useRef(0)
  const show = useCallback((status: GitStatus) => setGit({ status, stuck: stuck(status) }), [])
  const refresh = useCallback(async () => {
    asked.current = Date.now()
    // Without a connection the last one stays, and the sync status tells about that.
    const status = await getGitStatus().catch(() => undefined)
    if (status) show(status)
  }, [show])

  const every = !shown ? 15 * minute : git?.status.busy ? 2000 : 15_000
  useEffect(() => {
    const again = () => {
      if (!document.hidden && Date.now() - asked.current >= Math.min(every, minute)) void refresh()
    }
    if (shown || !asked.current) void refresh()
    const timer = setInterval(again, every)
    window.addEventListener('focus', again)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', again)
    }
  }, [shown, every, refresh])
  return { status: git?.status, stuck: !!git?.stuck, show, refresh }
}
