import type { Passage } from '../api'
import type { Vault } from '../sync/types'
import { availableName } from '../vault/paths'
import { firstPrompt, promptFolder } from '../vault/prompts'
import { passageMentions } from './context'

/**
 * A sent message as the text of a saved prompt. The passages that it quotes belong to
 * that one message, so each becomes a blank.
 */
export function reusable(text: string, passages?: Passage[]) {
  const mentions = passageMentions(text, passages)
  const several = new Set(mentions.map(({ passage }) => passage.id)).size > 1
  return mentions.reduceRight(
    (result, { from, to, passage }) =>
      `${result.slice(0, from)}{{Selection${several ? ` ${passage.id}` : ''}}}${result.slice(to)}`,
    text,
  )
}

/** Makes a note for a prompt. Another one can have the same name, so it may get a number. */
export const savePrompt = (vault: Vault, name: string, text: string) =>
  vault.create(availableName(vault.entries, promptFolder(vault.entries), `${name}.md`), 'note', text)

/** Makes the first prompt, an example to write over. */
export const createFirstPrompt = (vault: Vault) => savePrompt(vault, 'Untitled', firstPrompt)
