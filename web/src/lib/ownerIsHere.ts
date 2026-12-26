// Somebody who reads touches nothing for a while.
const patience = 2 * 60_000

let last = Date.now()
if (typeof window !== 'undefined')
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus'])
    window.addEventListener(type, () => (last = Date.now()), { capture: true, passive: true })

/** Whether somebody is in front of this page, as far as one can tell. */
export const ownerIsHere = () => !document.hidden && Date.now() - last < patience
