import { bodyStart, properties } from '../markdown/properties'
import { promptNotes } from './noteFolders'
import { relocate } from './templates'

// A saved prompt is an ordinary note in the folder Prompts at the root of the
// vault. The owner picks it by its name in the chat, and its text becomes their
// message. internal/templates/prompts.go has the same rules for MCP clients.

export const { notes: savedPrompts, path: promptFolder } = promptNotes

/** What the list shows beside the name of a saved prompt. */
export function promptDescription(text: string) {
  return (
    properties(text)
      .fields.find((field) => field.name === 'description')
      ?.value.trim() ?? ''
  )
}

/**
 * What a saved prompt adds to a message about the note at `to`, with its blanks and
 * dates still to be filled in. Its properties are about the prompt and stay with it.
 */
export function promptText(text: string, from: string, to: string) {
  text = text.replace(/^\uFEFF/, '')
  return relocate(text.slice(bodyStart(text)), from, to).trim()
}

const longest = 40

/** A name for a prompt after its first words, until the owner gives it a better one. */
export function promptName(text: string) {
  const line = text
    .split('\n')
    .map((line) =>
      line
        // Blanks and the marks of Markdown say little, and a filename can't have the others.
        .replace(/\{\{[^{}]*\}\}|^[\s#>*+-]+|[*_~`]/g, '')
        // One sentence is enough, but not one word, as in "Hi! How are you?"
        .replace(/^(\s*\S+\s.*?)[.!?:]\s.*/, '$1')
        .replace(/[\p{Cc}/\\:?"<>|\s]+/gu, ' ')
        .replace(/^[\s.]+|[\s.,;!]+$/g, ''),
    )
    .find(Boolean)
  if (!line) return 'Prompt'
  const short =
    line.length > longest
      ? line
          .slice(0, longest + 1)
          .replace(/\s+\S*$/, '')
          .slice(0, longest)
          // Never half of a character: no file can have that in its name.
          .replace(/[\ud800-\udbff]$/, '')
      : line
  return short[0].toUpperCase() + short.slice(1)
}

/** What the first prompt starts with: an example to write over. */
export const firstPrompt = `---
description: The main points for someone who was not there
---

Summarize this note for {{Who is it for?}} in five points at most. Then list the questions that are still open.
`
