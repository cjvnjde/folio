import { json, request, sending } from './http'
import type * as wire from './wire/ai'
import type { Entry } from './wire/vault'

// A change to another file that a run proposes. The server sends only what
// a kind needs (plan in internal/ai/plan.go).
export type VaultAction =
  | { kind: 'edit'; path: string; entry: Entry; edits: wire.ProposedEdit[] }
  | { kind: 'move'; path: string; entry: Entry; to: string }
  | { kind: 'create_note'; path: string; text: string }
  | { kind: 'create_folder'; path: string }
  | { kind: 'edit_canvas'; path: string; entry: Entry; canvas: wire.CanvasEdit[] }
  | { kind: 'create_canvas'; path: string; canvas: wire.CanvasEdit[] }

// One message of a run's event stream.
export interface RunEvent extends Omit<wire.RunEvent, 'actions'> {
  actions?: VaultAction[]
}

// What the browser did with the changes a run proposed.
export type EditOutcome = wire.EditOutcome['outcome']

const run = (id: string) => `/api/ai/runs/${encodeURIComponent(id)}`

// The provider's models and the owner's choices among them.
export function getModels() {
  return json<wire.ModelCatalog>('/api/ai/models')
}

export function saveModels(settings: wire.ModelSettings) {
  return json<wire.Config>('/api/ai/models', sending('PUT', settings))
}

// Starts a run in the background. Sending the same request again starts
// nothing new: the answer names the run to follow with runEvents.
export function startRun(body: wire.RunRequest, signal?: AbortSignal) {
  return json<wire.RunStarted>('/api/ai/runs', sending('POST', body, signal))
}

// The messages of a run as RunEvent JSON. After a lost connection the
// stream continues where it stopped.
export function runEvents(id: string) {
  return new EventSource(`${run(id)}/events`)
}

// Answers what a run asked about a canvas.
export function answerCanvas(id: string, call: string, result: wire.CanvasResult, signal?: AbortSignal) {
  return json<void>(`${run(id)}/canvas/${encodeURIComponent(call)}`, sending('PUT', result, signal))
}

// Fails with status 404 when the run is unknown or already forgotten.
export function stopRun(id: string, signal?: AbortSignal) {
  return json<void>(run(id), { method: 'DELETE', signal })
}

// Records in the chat history whether the proposed changes were applied.
export function reportOutcome(requestId: string, outcome: EditOutcome, signal?: AbortSignal) {
  return json<wire.EditOutcome>(
    `${run(requestId)}/outcome`,
    sending('PUT', { outcome } satisfies wire.EditOutcome, signal),
  )
}

// A note's chats.
export function getConversations(documentId: string, signal?: AbortSignal) {
  return json<wire.Conversation[]>(`/api/files/${encodeURIComponent(documentId)}/chat`, { signal })
}

// A new picture, or with a source a changed copy of that one.
export async function requestImage(body: wire.ImageRequest, signal?: AbortSignal) {
  const response = await request('/api/ai/images', sending('POST', body, signal))
  return response.blob()
}

export function sendImageComment(comment: wire.ImageComment, signal?: AbortSignal) {
  return json<wire.ImageDecision>('/api/ai/image-comment', sending('POST', comment, signal))
}

// Emoji that fit a description, best first.
export async function suggestEmoji(query: string, signal?: AbortSignal) {
  const body: wire.EmojiRequest = { query }
  return (await json<wire.EmojiSuggestions>('/api/ai/emoji', sending('POST', body, signal))).emoji
}
