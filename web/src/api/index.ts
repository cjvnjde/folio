// The browser's side of the server API: one function per route, and the
// types of what they send and receive.
//
// - session.ts, vault.ts, sizes.ts, folds.ts, state.ts, words.ts, dictionaries.ts, git.ts,
//   assistant.ts and push.ts call the routes that internal/server/routes.go and internal/ai/routes.go list
// - wire/ mirrors the Go types of the request and response bodies
// - http.ts is the one place that talks to fetch
//
// Nothing outside this folder builds an /api address.
export { ApiError, statusOf } from './http'
export * from './session'
export * from './vault'
export * from './sizes'
export * from './folds'
export * from './state'
export * from './words'
export * from './dictionaries'
export * from './git'
export * from './assistant'
export * from './push'
export type { Status as GitStatus } from './wire/backup'
export type {
  BlockPlace,
  Document,
  Entry,
  Fold,
  Folds,
  Hit,
  KeptFold,
  Kind,
  Message,
  Operation,
  Receipt,
  References,
  Revision,
  SearchIndexStats,
  Tag,
  Thread,
} from './wire/vault'
export type {
  AppState,
  BlockSize,
  Dictionary,
  DictionaryFiles,
  FoldsChange,
  KeptSize,
  KeptState,
  NewDictionary,
  Page,
  Session as ServerSession,
  Sizes,
  SizesChange,
  StateChange,
  StateChanges,
  SyncFailure,
  Tree,
  Words,
  WordsChange,
} from './wire/server'
export type {
  Activity,
  Addition,
  ActivityKind,
  AnswerActivity,
  AnswerEdits,
  AvailableModel,
  BlockLayout,
  CachedEmbeddingModel,
  ChatCost,
  ChatMessage,
  ChangesClaim,
  ChangesSaved,
  CodeRun,
  Compacted,
  CompactChatRequest,
  Config as AIConfig,
  ConnectionStatus,
  ConnectionTestResult,
  ChatInfo,
  Conversation,
  Drawing,
  HandoffChatRequest,
  HandoffChatResult,
  ImageRequest,
  Mark,
  MCPServerInput,
  MCPServerTestInput,
  ModelCatalog,
  ModelSettings,
  NewPicture,
  OpenFile,
  Frame,
  Passage,
  PlacedMark,
  Point,
  ProposedEdit,
  ProviderInfo,
  ProviderInput,
  ProviderProtocol,
  ProviderTestInput,
  ProviderProblem,
  ProviderSource,
  Memory,
  Personal,
  PersonalChange,
  Remembered,
  Source,
  ModelCost,
  ModelChoice,
  ModelPrice,
  RunInfo,
  RunMessage,
  RunRequest,
  RunStarted,
  SearchBackendKind,
  SearchIndexStatus,
  SearchSettingsInput,
  SearchSettingsView,
  SearchStatusResponse,
  SearchTestInput,
  TextChange,
  Picture,
  ServerCall,
  ServerInfo,
  ServerQuestion,
  Choice,
  OwnerAnswer,
  OwnerQuestion,
  ServerTool,
  Task,
  TaskList,
  TaskSwitch,
  TaskTools,
  PlanStep,
  StepStatus,
} from './wire/ai'
export type { CanvasCall, CanvasEdit, CanvasResult, Shape, ShapeColor, ShapeKind } from './wire/tools'
