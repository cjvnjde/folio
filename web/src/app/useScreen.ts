import { useEffect, useLayoutEffect } from 'react'
import type { Session } from '../session/session'
import { rememberTheme, showTheme } from '../ui/theme'
import { useTouch } from '../ui/typing'
import { useMediaQuery } from '../ui/useMediaQuery'

export interface Screen {
  // The page is alone: the tree is a drawer and every panel a sheet.
  small: boolean
  // The top bar has no room for all of its buttons.
  phone: boolean
  // There is room for the tree or a panel beside the page, not for both.
  narrow: boolean
  // It is mainly used by touch, so the focus brings up a keyboard.
  touch: boolean
  dark: boolean
}

/** What the screen has room for, and its theme. style.css has the same widths. */
export function useScreen(theme: Session['theme']): Screen {
  const small = useMediaQuery('(max-width: 760px)')
  const phone = useMediaQuery('(max-width: 480px)')
  const narrow = useMediaQuery('(max-width: 1120px)')
  const touch = useTouch()
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)')
  const dark = theme === 'dark' || (theme === 'system' && systemDark)
  useLayoutEffect(() => showTheme(dark), [dark])
  useEffect(() => rememberTheme(theme), [theme])
  return { small, phone, narrow, touch, dark }
}
