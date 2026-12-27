import type { Passage } from '../api'
import type { Vault } from '../sync/types'
import { availableName } from '../vault/paths'
import { firstPrompt, promptFolder } from '../vault/prompts'
import { partMentions } from './parts'

/**
 * A sent message as the text of a saved prompt. The parts that it points at belong to that
 * one message, so each label becomes a blank, such as {{Quote}} or {{Image 2}}.
 */
export function reusable(text: string, passages?: Passage[]) {
  const mentions = partMentions(text, passages)
  return mentions.reduceRight((result, { from, to, passage }) => {
    const several = mentions.some((one) => !!one.passage.image === !!passage.image && one.passage !== passage)
    const name = (passage.image ? 'Image' : 'Quote') + (several ? ` ${passage.id}` : '')
    return `${result.slice(0, from)}{{${name}}}${result.slice(to)}`
  }, text)
}

/** Makes a note for a prompt. Another one can have the same name, so it may get a number. */
export const savePrompt = (vault: Vault, name: string, text: string) =>
  vault.create(availableName(vault.entries, promptFolder(vault.entries), `${name}.md`), 'note', text)

/** Makes the first prompt, an example to write over. */
export const createFirstPrompt = (vault: Vault) => savePrompt(vault, 'Untitled', firstPrompt)
