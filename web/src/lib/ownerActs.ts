// Whether the owner does something on this page. What another device chose may move the text
// only as long as they don't.

let acts = 0
let lastAct = 0
// As many there were when the page was opened, or when it came back to the screen.
let atReturn = 0
// Who does nothing for so long, but something on another device, is not here.
const pause = 60_000

function act() {
  acts++
  lastAct = Date.now()
}

if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'])
    window.addEventListener(type, act, { capture: true, passive: true })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) atReturn = acts
  })
}

/** How often they did something. Another number later says that they did more. */
export const actsSoFar = () => acts

/** Whether they are somewhere else, or came back and only looked at the page since then. */
export const isAway = () => document.hidden || acts === atReturn || Date.now() - lastAct > pause
