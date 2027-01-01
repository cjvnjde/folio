import type { ChatMessage, Conversation } from '../../api'

/** The versions of a message, for the arrows between them. */
export interface Versions {
  /** The one that shows, from 0. */
  at: number
  /** For each version, the last question of the chat that goes on from it. */
  ends: string[]
}

export interface ShownChat {
  /** The last one is a question if that has no answer yet. */
  messages: ChatMessage[]
  /** By message. Only those with more than one version are there, and an answer that is still on its way. */
  versions: Map<string, Versions>
  /** The answer at the end, which the next message follows. It can still be on its way. */
  last?: string
}

/** A question without an answer: that is on its way, or it failed. */
export interface OpenTurn {
  question: ChatMessage
  /** The answer before it, or nothing for the first message. */
  after: string
  /** It only stays as one version among others. Alone, it goes back into the field. */
  failed?: boolean
}

interface Turn {
  question: ChatMessage
  answer?: ChatMessage
  /** The ID of the answer, which is known before that is there. */
  answerId: string
  after: string
}

/** The ID that the answer to a question gets, here and on the server. */
export const answerTo = (question: string) => question.replace(/user$/, 'ai')

const sameQuestion = (a: ChatMessage, b: ChatMessage) =>
  a.text === b.text && JSON.stringify(a.passages) === JSON.stringify(b.passages)

const sentAt = ({ question }: Turn) => Date.parse(question.at) || 0

/** A chat with all versions of its messages: each message follows an answer, and several can follow the same. */
export class ChatTree {
  /** In the order in which the questions were sent, whichever answer was there first. */
  private readonly turns: Turn[] = []
  private readonly byAnswer: Map<string, Turn>

  constructor(chat: Conversation | undefined, open: OpenTurn[] = []) {
    const isOpen = new Set(open.filter(({ failed }) => !failed).map(({ question }) => question.id))
    const messages = chat?.messages ?? []
    messages.forEach((answer, index) => {
      const question = messages[index - 1]
      if (answer.author !== 'ai' || question?.author !== 'user' || isOpen.has(question.id)) return
      const after = question.after ?? messages[index - 2]?.id ?? ''
      this.turns.push({ question, answer, answerId: answer.id, after })
    })
    for (const { question, after, failed } of open) {
      const isThere = this.turns.some((turn) => turn.question.id === question.id)
      const others = [...this.turns, ...open.filter((turn) => !turn.failed)]
      if (isThere || (failed && !others.some((turn) => turn.after === after))) continue
      this.turns.push({ question, answerId: answerTo(question.id), after })
    }
    this.turns.sort((a, b) => sentAt(a) - sentAt(b))
    this.byAnswer = new Map(this.turns.map((turn) => [turn.answerId, turn]))
  }

  /** When the last message was sent, for one that comes after all others. */
  get newest() {
    return Math.max(0, ...this.turns.map(sentAt))
  }

  /** Whether this question or answer is in one of the versions. */
  has(message: string) {
    return this.turns.some(({ question, answerId }) => question.id === message || answerId === message)
  }

  textOf(question: string) {
    return this.turns.find((turn) => turn.question.id === question)?.question.text
  }

  private pathTo(turn?: Turn) {
    const path: Turn[] = []
    for (; turn; turn = this.byAnswer.get(turn.after)) path.push(turn)
    return path.reverse()
  }

  /** Where the chat goes on from a turn, always to the newest message. */
  private endOf(start: Turn) {
    return this.turns.findLast((turn) => this.pathTo(turn).includes(start))!
  }

  /** The answer at the end of the newest version that has this one. */
  endAfter(answer: string) {
    const turn = this.byAnswer.get(answer)
    return turn && this.endOf(turn).answerId
  }

  /**
   * The chat as it shows: when a message was changed or answered again, one version of it and what
   * follows that. Without a question that it goes through, it ends with the newest message.
   */
  show(through?: string): ShownChat {
    const { turns } = this
    const start = turns.find(({ question }) => question.id === through)
    const path = this.pathTo(start ? this.endOf(start) : turns.at(-1))
    const endsOf = (versions: Turn[]) => versions.map((turn) => this.endOf(turn).question.id)
    const versions = new Map<string, Versions>()
    for (const turn of path) {
      const others = turns.filter(({ after }) => after === turn.after)
      if (others.length < 2) continue
      // The same question again has only another answer.
      const answers = others.filter(({ question }) => sameQuestion(question, turn.question))
      if (answers.length > 1)
        versions.set(turn.answerId, { at: answers.indexOf(turn), ends: endsOf(answers) })
      const questions = others.filter(
        ({ question }, index) =>
          others.findLastIndex((other) => sameQuestion(other.question, question)) === index,
      )
      if (questions.length > 1)
        versions.set(turn.question.id, {
          at: questions.findIndex(({ question }) => sameQuestion(question, turn.question)),
          ends: endsOf(questions),
        })
    }
    return {
      messages: path.flatMap(({ question, answer }) => (answer ? [question, answer] : [question])),
      versions,
      last: path.at(-1)?.answerId,
    }
  }
}
