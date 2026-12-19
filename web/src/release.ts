import { useEffect, useState } from 'react'

export const release = import.meta.env.PROD ? import.meta.env.FOLIO_RELEASE : 'Development build'

// The worker may change while an editor, table or chat draft is active.
// Let the owner pick when to reload. Ordinary navigations already use fresh HTML.
export function useDeployedRelease(settingsOpen: boolean) {
  const [deployed, setDeployed] = useState<string>()
  useEffect(() => {
    if (!import.meta.env.PROD) return
    const check = async () => {
      try {
        const response = await fetch('/version.json', { cache: 'no-store' })
        if (!response.ok) return
        const data = await response.json()
        if (typeof data.release === 'string') setDeployed(data.release)
      } catch {
        // The installed version remains available offline.
      }
    }
    if (settingsOpen) void check()
    navigator.serviceWorker?.addEventListener('controllerchange', check)
    return () => navigator.serviceWorker?.removeEventListener('controllerchange', check)
  }, [settingsOpen])
  return deployed && deployed !== release ? deployed : undefined
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // The workspace is loaded on demand, often after the sign-in page's load event.
  const register = async () => {
    try {
      const worker = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      const update = () => {
        if (!document.hidden && navigator.onLine) void worker.update().catch(() => {})
      }
      window.addEventListener('online', update)
      document.addEventListener('visibilitychange', update)
      setInterval(update, 60 * 60 * 1000)
    } catch {
      // Keep the online editor usable if service workers are unavailable.
    }
  }
  if (document.readyState === 'complete') void register()
  else window.addEventListener('load', register, { once: true })
}
