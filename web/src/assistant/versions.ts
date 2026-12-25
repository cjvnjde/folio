import type { ChatMessage, Conversation } from '../api'

/** The versions of a message, for the arrows between them. */
export interface Versions {
  /** The one that shows, from 0. */
  at: number
  /** For each version, the last question of the chat that goes on from it. */
  ends: string[]
}

export interface ShownChat {
  messages: ChatMessage[]
  /** By message. Only those with more than one version are there. */
  versions: Map<string, Versions>
}

/** Where a chat ends: at a question that was answered, or right after an answer. */
export interface ChatEnd {
  question?: string
  after?: string
}

interface Turn {
  question: ChatMessage
  answer: ChatMessage
  /** The answer before it, or nothing for the first message. */
  after: string
}

function turnsOf(messages: ChatMessage[]) {
  const turns: Turn[] = []
  messages.forEach((answer, index) => {
    const question = messages[index - 1]
    if (answer.author !== 'ai' || question?.author !== 'user') return
    turns.push({ question, answer, after: question.after ?? messages[index - 2]?.id ?? '' })
  })
  return turns
}

const sameQuestion = (a: ChatMessage, b: ChatMessage) =>
  a.text === b.text && JSON.stringify(a.passages) === JSON.stringify(b.passages)

/**
 * A chat as it shows: when a message was changed or answered again, one version of it
 * and what follows that. Without an end, the chat goes to its newest message.
 */
export function shownChat({ messages }: Conversation, end: ChatEnd = {}): ShownChat {
  const turns = turnsOf(messages)
  const byAnswer = new Map(turns.map((turn) => [turn.answer.id, turn]))
  const path: Turn[] = []
  const last =
    end.after !== undefined
      ? byAnswer.get(end.after)
      : (turns.find((turn) => turn.question.id === end.question) ?? turns.at(-1))
  for (let turn = last; turn; turn = byAnswer.get(turn.after)) path.unshift(turn)

  // Where the chat goes on from a turn, always to the newest message.
  function endOf(start: Turn) {
    const following = new Set([start.answer.id])
    let end = start
    for (const turn of turns) {
      if (!following.has(turn.after)) continue
      following.add(turn.answer.id)
      end = turn
    }
    return end.question.id
  }
  const versions = new Map<string, Versions>()
  for (const turn of path) {
    const others = turns.filter(({ after }) => after === turn.after)
    if (others.length < 2) continue
    // The same question again has only another answer.
    const answers = others.filter(({ question }) => sameQuestion(question, turn.question))
    if (answers.length > 1)
      versions.set(turn.answer.id, { at: answers.indexOf(turn), ends: answers.map(endOf) })
    const questions = others.filter(
      ({ question }, index) =>
        others.findLastIndex((other) => sameQuestion(other.question, question)) === index,
    )
    if (questions.length > 1)
      versions.set(turn.question.id, {
        at: questions.findIndex(({ question }) => sameQuestion(question, turn.question)),
        ends: questions.map(endOf),
      })
  }
  return { messages: path.flatMap(({ question, answer }) => [question, answer]), versions }
}
