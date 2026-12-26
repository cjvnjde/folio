import { LoadError } from '../../lib/lazyPart'

let code: typeof import('@replit/codemirror-vim') | undefined

/** Gets the keys of Vim, which few people use. They have to be here before a note opens. */
export async function loadVim() {
  code ??= await import('@replit/codemirror-vim')
}

/** The keys of Vim. Without them, its commands would be typed into the note. */
export function loadedVim() {
  if (!code) throw new LoadError('The keys of Vim did not load.')
  return code
}
