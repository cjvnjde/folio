import type { Answer, Question } from './spelling.worker'

/** What the worker tells about words. */
export type Known = Exclude<Answer, { error: string }>

/** Starts the worker that knows the dictionaries. It fails when it can't be loaded, or breaks. */
export function openWorker(hear: (answer: Known) => void, fail: () => void) {
  const worker = new Worker(new URL('./spelling.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = ({ data }: MessageEvent<Answer>) => ('error' in data ? fail() : hear(data))
  worker.onerror = (event) => {
    event.preventDefault()
    fail()
  }
  return {
    ask: (question: Question) => worker.postMessage(question),
    close: () => worker.terminate(),
  }
}
