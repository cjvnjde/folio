import { useEffect, useRef, type RefObject } from 'react'
import { isStill } from '../ui/motion'
import { useStableCallback } from '../ui/useStableCallback'

/** A setting that the owner picked in the search of the settings. */
export interface SettingHit {
  id: string
  /** The setting to show where that one isn't there. */
  fallbackId?: string
  focusControl: boolean
}

/** Scrolls to a setting and lights it up, once. It waits a moment for parts that still load. */
export function useSettingHit(
  page: RefObject<HTMLElement | null>,
  pageKey: string | undefined,
  hit: SettingHit | undefined,
  onDone: () => void,
) {
  const done = useStableCallback(onDone)
  const appliedHit = useRef<SettingHit>(undefined)
  const timers = useRef<{ focus?: number; cleanup?: number; el?: HTMLElement }>({})

  useEffect(() => {
    const running = timers.current
    return () => {
      window.clearTimeout(running.focus)
      window.clearTimeout(running.cleanup)
    }
  }, [])

  useEffect(() => {
    if (!hit || appliedHit.current === hit) return
    const root = page.current
    if (!root) return
    let settled = false
    let giveUpTimer: number | undefined
    let observer: MutationObserver | undefined

    const byId = (targetId: string) =>
      [...root.querySelectorAll<HTMLElement>('[data-setting-id]')].find(
        (el) => el.dataset.settingId === targetId,
      )

    const apply = (el: HTMLElement) => {
      settled = true
      appliedHit.current = hit
      observer?.disconnect()
      window.clearTimeout(giveUpTimer)
      window.clearTimeout(timers.current.focus)
      window.clearTimeout(timers.current.cleanup)
      timers.current.el?.classList.remove('is-setting-hit')
      el.scrollIntoView?.({ behavior: isStill() ? 'instant' : 'smooth', block: 'center' })
      el.classList.remove('is-setting-hit')
      el.getBoundingClientRect()
      el.classList.add('is-setting-hit')
      timers.current.el = el
      if (hit.focusControl) {
        const control = el.matches('button, input, textarea, select, [role="combobox"], [tabindex]')
          ? el
          : [...el.querySelectorAll<HTMLElement>('input, textarea, select, [role="combobox"], button')].find(
              (it) => it.tabIndex >= 0 && !it.matches(':disabled, [aria-disabled="true"]'),
            )
        // Defer focus past the Enter keyup so a newly focused button or select trigger doesn't activate.
        timers.current.focus = window.setTimeout(() => control?.focus({ preventScroll: true }), 0)
      }
      timers.current.cleanup = window.setTimeout(() => {
        el.classList.remove('is-setting-hit')
        if (timers.current.el === el) timers.current.el = undefined
      }, 1500)
      done()
    }

    const find = () => byId(hit.id) ?? (hit.fallbackId ? byId(hit.fallbackId) : undefined)
    const immediate = find()
    if (immediate) {
      apply(immediate)
    } else {
      observer = new MutationObserver(() => {
        if (settled) return
        const found = find()
        if (found) apply(found)
      })
      observer.observe(root, { childList: true, subtree: true })
      giveUpTimer = window.setTimeout(() => {
        observer?.disconnect()
        appliedHit.current = hit
        done()
      }, 2000)
    }
    return () => {
      observer?.disconnect()
      window.clearTimeout(giveUpTimer)
    }
  }, [hit, pageKey, page, done])
}
