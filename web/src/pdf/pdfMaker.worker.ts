import program from 'dompdf.js/wasm?url'
import { errorMessage } from '../lib/errors'

// A worker has a policy of its own, and the server sends one that lets this worker run WebAssembly.
// It knows the worker by the name of this file, see serveApp in internal/server/server.go.

export type Answer = { pdf: Uint8Array<ArrayBuffer> } | { error: string }

// What the program of dompdf.js offers. Its own worker comes as a blob, which the page may not run.
interface Program {
  memory: WebAssembly.Memory
  alloc: (size: number) => number
  dealloc: (at: number, size: number) => void
  render_pdf: (at: number, size: number) => number
  render_pdf_len: () => number
}

async function make(pages: Uint8Array) {
  const response = await fetch(program)
  if (!response.ok) throw new Error(`Could not load what makes a PDF (${response.status})`)
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
    env: { report_progress() {} },
  })
  const { memory, alloc, dealloc, render_pdf, render_pdf_len } = instance.exports as unknown as Program
  const input = alloc(pages.length)
  new Uint8Array(memory.buffer).set(pages, input)
  const output = render_pdf(input, pages.length)
  dealloc(input, pages.length)
  if (!output) throw new Error('Could not make the PDF')
  return new Uint8Array(memory.buffer).slice(output, output + render_pdf_len())
}

self.onmessage = async ({ data }: MessageEvent<Uint8Array>) => {
  try {
    const pdf = await make(data)
    self.postMessage({ pdf } satisfies Answer, { transfer: [pdf.buffer] })
  } catch (error) {
    self.postMessage({ error: errorMessage(error) } satisfies Answer)
  }
}
