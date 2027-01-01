import { initSync } from '@ironcalc/wasm'
import program from '@ironcalc/wasm/wasm_bg.wasm?url&inline'

// A test has no network to load the engine from.
initSync({ module: Uint8Array.from(atob(program.split(',')[1]), (letter) => letter.charCodeAt(0)) })
