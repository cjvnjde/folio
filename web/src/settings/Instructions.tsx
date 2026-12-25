import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'

/** The server refuses more. */
const limit = 4000

/** What the owner wants the assistant to always follow. It saves by itself. */
export function Instructions({ text, save }: { text: string; save: (text: string) => Promise<void> }) {
  const [value, setValue] = useState(text)
  const [state, setState] = useState<'saved' | 'failed'>()
  const latest = useRef({ value, save })
  latest.current = { value, save }
  const saved = useRef(text)
  const timer = useRef<number>(undefined)
  const [queue] = useState(() => ({ last: Promise.resolve() }))
  const store = useRef((gone: boolean) => {
    window.clearTimeout(timer.current)
    // One after the other, or an older text could arrive last.
    queue.last = queue.last.then(async () => {
      const { value: next, save: send } = latest.current
      if (next === saved.current) return
      try {
        await send(next)
        saved.current = next
        setState('saved')
      } catch (failure) {
        setState('failed')
        if (gone) notify(`Your instructions were not saved: ${errorMessage(failure)}`)
      }
    })
  }).current
  useEffect(() => () => store(true), [store])
  return (
    <div className="instructions">
      <div className="instructions-head">
        <span id="instructions-name">Instructions</span>
        {state === 'saved' && <small role="status">Saved</small>}
        {state === 'failed' && <small role="alert">Not saved. It tries again when you go on.</small>}
      </div>
      <small id="instructions-about">What the assistant should always follow</small>
      <textarea
        aria-labelledby="instructions-name"
        aria-describedby="instructions-about"
        placeholder="Answer in short sentences. Use metric units."
        maxLength={limit}
        value={value}
        onChange={(event) => {
          setValue(event.target.value)
          setState(undefined)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => store(false), 800)
        }}
        onBlur={() => store(false)}
      />
    </div>
  )
}
