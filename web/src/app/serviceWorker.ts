import { useEffect, useState } from 'react'
import { demo } from '../lib/demo'
import { release } from '../lib/release'
import { renewNotifications } from '../settings/notifications'

// The worker may change while an editor, table or chat draft is active.
// Let the owner pick when to reload. Ordinary navigations already use fresh HTML.
export function useDeployedRelease(settingsOpen: boolean) {
  const [deployed, setDeployed] = useState<string>()
  useEffect(() => {
    if (!import.meta.env.PROD || demo) return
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

async function register() {
  try {
    const worker = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    const update = () => {
      if (!document.hidden && navigator.onLine) void worker.update().catch(() => {})
    }
    window.addEventListener('online', update)
    document.addEventListener('visibilitychange', update)
    setInterval(update, 60 * 60 * 1000)
    void renewNotifications(worker).catch(() => {})
  } catch {
    // Keep the online editor usable if service workers are unavailable.
  }
}

/** Keeps the installed app up to date. Call it once, when the workspace opens. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  // The workspace is loaded on demand, often after the sign-in page's load event.
  if (document.readyState === 'complete') void register()
  else window.addEventListener('load', () => void register(), { once: true })
}
