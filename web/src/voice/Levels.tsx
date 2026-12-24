import { useEffect, useRef, useState } from 'react'
import { clock } from './clock'
import './voice.css'

/** The microphone, for what shows its time and level. */
export interface Meter {
  /** The length so far. */
  seconds: () => number
  /** How loud it is now, from 0 to 1. */
  level: () => number
  /** Whether it records at this moment. */
  live: () => boolean
}

/** The length of the recording. It moves by itself. */
export function RecordedTime({ meter }: { meter: Meter }) {
  const [time, setTime] = useState(() => clock(meter.seconds()))
  useEffect(() => {
    const timer = setInterval(() => meter.live() && setTime(clock(meter.seconds())), 250)
    return () => clearInterval(timer)
  }, [meter])
  return (
    <span className="voice-time" role="timer">
      {time}
    </span>
  )
}

const bar = 3
const gap = 2

/** How loud it was in the last seconds, the newest on the right. */
export function Levels({ meter }: { meter: Meter }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const host = canvas.current!
    const levels: number[] = []
    const draw = () => {
      const context = host.getContext('2d')
      if (!context) return
      const { clientWidth: width, clientHeight: height } = host
      const scale = devicePixelRatio
      host.width = width * scale
      host.height = height * scale
      context.scale(scale, scale)
      context.fillStyle = getComputedStyle(host).color
      const room = Math.ceil(width / (bar + gap))
      levels.splice(0, levels.length - room)
      for (let i = 0; i < room; i++) {
        const level = levels.at(-1 - i) ?? 0
        const size = Math.max(bar, level * height)
        context.globalAlpha = level ? 1 : 0.35
        context.beginPath()
        context.roundRect(width - (i + 1) * (bar + gap) + gap, (height - size) / 2, bar, size, bar / 2)
        context.fill()
      }
    }
    draw()
    const timer = setInterval(() => {
      // While it pauses, the last seconds stay.
      if (meter.live()) levels.push(meter.level())
      draw()
    }, 100)
    return () => clearInterval(timer)
  }, [meter])
  return <canvas ref={canvas} className="voice-levels" aria-hidden="true" />
}
