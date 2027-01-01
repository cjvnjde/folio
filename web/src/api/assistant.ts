import { bytes, json, limited, request, sending } from './http'
import type * as wire from './wire/ai'
import type { CanvasEdit, CanvasResult } from './wire/tools'
import type { Entry, Fold, KeptSize, Thread } from './wire/vault'

// A change that a run proposes, other than in the open note. The server sends
// only what a kind needs (proposal in internal/ai/changes.go). Without an entry
// it is about a file that a change before it makes.
export type VaultAction = { path: string } & (
  | { kind: 'edit'; entry: Entry; edits: wire.ProposedEdit[] }
  | { kind: 'move'; entry?: Entry; to: string }
  | { kind: 'icon'; entry?: Entry; picture?: string }
  | { kind: 'create_note'; text: string }
  | { kind: 'create_folder' }
  | { kind: 'create_file'; text: string }
  | { kind: 'copy'; entry: Entry; revision?: number }
  | { kind: 'trash'; entry?: Entry }
  | { kind: 'restore'; entry: Entry; revision?: number }
  | { kind: 'edit_file'; entry?: Entry; edits: wire.ProposedEdit[] }
  | { kind: 'edit_canvas'; entry: Entry; canvas: CanvasEdit[]; revision?: number }
  | { kind: 'create_canvas'; entry?: Entry; canvas?: CanvasEdit[]; revision?: number }
  | { kind: 'thread' | 'delete_thread'; entry?: Entry; thread: Thread; anchored?: boolean }
  | { kind: 'fold'; entry?: Entry; folds: Fold[] }
  | { kind: 'resize'; entry?: Entry; sizes: KeptSize[] }
)

// One message of a run's event stream.
export interface RunEvent extends Omit<wire.RunEvent, 'actions'> {
  actions?: VaultAction[]
}

// What the browser did with the changes a run proposed.
export type EditOutcome = wire.EditOutcome['outcome']

const run = (id: string) => `/api/ai/runs/${encodeURIComponent(id)}`

// The provider's models and the owner's choices among them.
export function getModels(signal?: AbortSignal) {
  return json<wire.ModelCatalog>('/api/ai/models', { signal })
}

export function saveModels(settings: wire.ModelSettings) {
  return json<wire.Config>('/api/ai/models', sending('PUT', settings))
}

const provider = (id: string) => `/api/ai/providers/${encodeURIComponent(id)}`

export function addProvider(input: wire.ProviderInput) {
  return json<wire.Config>('/api/ai/providers', sending('POST', input))
}

export function updateProvider(id: string, input: wire.ProviderInput) {
  return json<wire.Config>(provider(id), sending('PUT', input))
}

export function deleteProvider(id: string) {
  return json<wire.Config>(provider(id), { method: 'DELETE' })
}

export function testProvider(input: wire.ProviderTestInput) {
  return json<wire.ConnectionTestResult>('/api/ai/providers/test', sending('POST', input))
}

const mcpServer = (id: string) => `/api/ai/servers/${encodeURIComponent(id)}`

export function addMCPServer(input: wire.MCPServerInput) {
  return json<wire.Config>('/api/ai/servers', sending('POST', input))
}

export function updateMCPServer(id: string, input: wire.MCPServerInput) {
  return json<wire.Config>(mcpServer(id), sending('PUT', input))
}

export function deleteMCPServer(id: string) {
  return json<wire.Config>(mcpServer(id), { method: 'DELETE' })
}

export function testMCPServer(input: wire.MCPServerTestInput) {
  return json<wire.ConnectionTestResult>('/api/ai/servers/test', sending('POST', input))
}

export function getSearchStatus(signal?: AbortSignal) {
  return json<wire.SearchStatusResponse>('/api/ai/search', { signal })
}

export function saveSearchSettings(input: wire.SearchSettingsInput) {
  return json<wire.SearchStatusResponse>('/api/ai/search', sending('PUT', input))
}

export function testSearch(input: wire.SearchTestInput) {
  return json<wire.ConnectionTestResult>('/api/ai/search/test', sending('POST', input))
}

export function estimateSearchIndex(model: string, force = false) {
  return json<wire.SearchIndexEstimate>(
    `/api/ai/search/estimate?model=${encodeURIComponent(model)}${force ? '&force=1' : ''}`,
  )
}

export function reindexSearch(force = false) {
  return json<wire.SearchIndexStatus>(`/api/ai/search/reindex${force ? '?force=1' : ''}`, { method: 'POST' })
}

export function cancelSearchReindex() {
  return json<wire.SearchIndexStatus>('/api/ai/search/reindex', { method: 'DELETE' })
}

export function clearSearchIndex(model?: string) {
  const qs = model ? `?model=${encodeURIComponent(model)}` : ''
  return json<wire.SearchIndexStatus>(`/api/ai/search/index${qs}`, { method: 'DELETE' })
}

// The owner's instructions for the assistant, and what it remembers.
export function getPersonal() {
  return json<wire.Personal>('/api/ai/personal')
}

export function changePersonal(change: wire.PersonalChange) {
  return json<wire.Personal>('/api/ai/personal', sending('PUT', change))
}

const memory = (id: string) => `/api/ai/memories/${encodeURIComponent(id)}`

export function putMemory(id: string, body: wire.MemoryText) {
  return json<wire.Memory>(memory(id), sending('PUT', body))
}

export async function deleteMemory(id: string) {
  await request(memory(id), { method: 'DELETE' })
}

// Starts a run in the background. Sending the same request again starts
// nothing new: the answer names the run to follow with runEvents.
export function startRun(body: wire.RunRequest, signal?: AbortSignal) {
  return json<wire.RunStarted>('/api/ai/runs', sending('POST', body, signal))
}

// The messages of a run as RunEvent JSON. After a lost connection the
// stream continues where it stopped. A page that can't make the changes of the
// run only watches it.
export function runEvents(id: string, watching?: boolean) {
  return new EventSource(`${run(id)}/events${watching ? '?watching' : ''}`)
}

// Adds to the message of a run. The assistant reads it with its next step. Fails with
// status 409 when the answer is already there.
export function addToRun(id: string, addition: wire.Addition, signal?: AbortSignal) {
  return json<void>(`${run(id)}/messages`, sending('POST', addition, signal))
}

// Tells that the owner sees what a run did, so that no other device has to tell them.
export function seeRun(id: string) {
  return json<void>(`${run(id)}/seen`, { method: 'PUT' })
}

/** A message that waits for an answer. The server adds the note when its turn comes. */
export type NextMessage = Omit<wire.RunRequest, 'text' | 'hash' | 'baseRevision'>

// Keeps the message that waits for a run, for the case that no page is there to send it.
// Fails with status 404 when the answer is already there.
export function keepNext(id: string, message: NextMessage) {
  return json<void>(`${run(id)}/next`, sending('PUT', message))
}
export function dropNext(id: string) {
  return json<void>(`${run(id)}/next`, { method: 'DELETE' })
}

// The runs that go on, on every device, and those that failed.
export function getRuns(signal?: AbortSignal) {
  return json<wire.RunInfo[]>('/api/ai/runs', { signal })
}

// Takes the changes of a finished run, to make them in the editor. Without a name
// for who takes them, the server saves them.
export function claimChanges(id: string, claim: wire.ChangesClaim, signal?: AbortSignal) {
  return json<wire.ChangesSaved>(`${run(id)}/changes`, sending('POST', claim, signal))
}

/**
 * Gives changes that this browser took back to the server, which saves those that are missing. It
 * also works in the last moment of a page.
 */
export function returnChanges(id: string, by: string, begun?: boolean) {
  const claim: wire.ChangesClaim = { by, back: true, begun }
  return json<wire.ChangesSaved>(`${run(id)}/changes`, { ...sending('POST', claim), keepalive: true })
}

// Answers what a run asked about a canvas.
export function answerCanvas(id: string, call: string, result: CanvasResult, signal?: AbortSignal) {
  return json<void>(`${run(id)}/canvas/${encodeURIComponent(call)}`, sending('PUT', result, signal))
}

// Answers whether a call to an MCP server may be made. Fails with status 404 when
// the run does not wait for it any more.
export function allowCall(id: string, call: string, allow: boolean, signal?: AbortSignal) {
  const body: wire.ServerPermission = { allow }
  return json<void>(`${run(id)}/calls/${encodeURIComponent(call)}`, sending('PUT', body, signal))
}

// Answers a question of the assistant. Fails with status 404 when the run does not wait
// for it any more.
export function answerQuestion(id: string, question: string, answer: wire.OwnerAnswer, signal?: AbortSignal) {
  return json<void>(`${run(id)}/questions/${encodeURIComponent(question)}`, sending('PUT', answer, signal))
}

// Lets a run that failed go on from its last step. Fails with status 404 when the
// server no longer has it.
export function continueRun(id: string, signal?: AbortSignal) {
  return json<wire.RunStarted>(`${run(id)}/continue`, { method: 'POST', signal })
}

// Stops a run, or forgets one that failed. Fails with status 404 when it is
// unknown or already forgotten.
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

/** All chats, only those without a note, only those in folders, or only those of notes. */
export type ChatKind = 'all' | 'own' | 'folder' | 'note'

// Chats, the latest first, or those that have the words of a search.
export function getChats(
  { search, kind, limit, offset }: { search?: string; kind?: ChatKind; limit?: number; offset?: number },
  signal?: AbortSignal,
) {
  const query = new URLSearchParams()
  if (search) query.set('search', search)
  if (kind && kind !== 'all') query.set('kind', kind)
  if (limit) query.set('limit', String(limit))
  if (offset) query.set('offset', String(offset))
  return json<wire.ChatList>(`/api/ai/chats?${query}`, { signal })
}

const chat = (id: string) => `/api/ai/chats/${encodeURIComponent(id)}`

// A chat without a note. It is empty while it has no messages.
export function getChat(id: string, signal?: AbortSignal) {
  return json<wire.Conversation>(chat(id), { signal })
}

// Gives a chat a name, or takes it away.
export async function renameChat(id: string, title: string) {
  await request(chat(id), sending('PUT', { title } satisfies wire.ChatTitle))
}

// Deletes a chat for good, and stops the answer that is on its way.
export async function deleteChat(id: string) {
  await request(chat(id), { method: 'DELETE' })
}

// Manually summarizes earlier messages of a chat in place while its cache is warm.
export function compactChat(id: string, body: wire.CompactChatRequest = {}, signal?: AbortSignal) {
  return json<wire.Compacted>(`${chat(id)}/compact`, sending('POST', body, signal))
}

// Starts a fresh chat seeded with a distilled brief from this conversation.
export function handoffChat(id: string, body: wire.HandoffChatRequest = {}, signal?: AbortSignal) {
  return json<wire.HandoffChatResult>(`${chat(id)}/handoff`, sending('POST', body, signal))
}

// A note's chats.
export function getConversations(documentId: string, signal?: AbortSignal) {
  return json<wire.Conversation[]>(`/api/files/${encodeURIComponent(documentId)}/chat`, { signal })
}

// What the answers in a note's chats and comments changed in its text.
export function getEdits(documentId: string, signal?: AbortSignal) {
  return json<wire.AnswerEdits>(`/api/files/${encodeURIComponent(documentId)}/chat/edits`, { signal })
}

// What the assistant did for its answers in a note's comments.
export function getCommentActivity(documentId: string, signal?: AbortSignal) {
  return json<wire.AnswerActivity>(`/api/files/${encodeURIComponent(documentId)}/chat/activity`, { signal })
}

// A new picture.
export async function requestImage(body: wire.ImageRequest, signal?: AbortSignal) {
  return bytes(await request('/api/ai/images', sending('POST', body, signal)))
}

// The words in a recording, or in a piece of one. The ending of its name tells the format.
export async function transcribe(sound: File, signal?: AbortSignal) {
  const body = new FormData()
  body.append('file', sound)
  const init = { method: 'POST', body, signal: limited(signal, sound.size) }
  return (await json<wire.Transcript>('/api/ai/transcripts', init)).text
}

// The address of the icon of a site that an answer cites. The server keeps a copy, so
// that the browser asks no other site.
export const siteIcon = (site: string) => `/api/ai/icons/${encodeURIComponent(site)}`

// Emoji that fit a description, best first.
export async function suggestEmoji(query: string, signal?: AbortSignal) {
  const body: wire.EmojiRequest = { query }
  return (await json<wire.EmojiSuggestions>('/api/ai/emoji', sending('POST', body, signal))).emoji
}

// What can come next at the caret of a note, with the space in front of it, or nothing.
export async function suggestWords(body: wire.WordsRequest, signal?: AbortSignal) {
  return (await json<wire.NextWords>('/api/ai/words', sending('POST', body, signal))).words
}

const task = (id: string) => `/api/ai/tasks/${encodeURIComponent(id)}`

// The automations that have a schedule, and how their last runs went.
export function getTasks() {
  return json<wire.TaskList>('/api/ai/tasks')
}

// Turns a task on or off. Fails with status 409 when its note is no longer the one
// that the owner sees.
export function switchTask(id: string, change: wire.TaskSwitch) {
  return json<wire.Task>(task(id), sending('PUT', change))
}

// What the MCP servers of a task offer that can change something.
export function getTaskTools(id: string, signal?: AbortSignal) {
  return json<wire.TaskTools>(`${task(id)}/tools`, { signal })
}

export function runTask(id: string) {
  return json<wire.Task>(`${task(id)}/run`, { method: 'POST' })
}
