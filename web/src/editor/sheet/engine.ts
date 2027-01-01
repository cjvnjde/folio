import initEngine from '@ironcalc/wasm'
import program from '@ironcalc/wasm/wasm_bg.wasm?url'

let started: Promise<unknown> | undefined
/** Starts the engine that calculates. Nothing else of it can be used before. */
export const startEngine = () =>
  (started ??= initEngine({ module_or_path: program }).catch((error: unknown) => {
    // It can be there at the next try.
    started = undefined
    throw error
  }))
