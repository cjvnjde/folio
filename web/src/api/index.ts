// The browser's side of the server API: one function per route, and the
// types of what they send and receive.
//
// - session.ts, vault.ts, sizes.ts, folds.ts, state.ts, words.ts, dictionaries.ts, git.ts,
//   assistant.ts, runStreams.ts and push.ts call the routes that internal/server/routes.go and internal/ai/routes.go list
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
export * from './runStreams'
export * from './push'
export type { Status as GitStatus } from './wire/backup'
export type {
  AppState,
  BlockLayout,
  BlockPlace,
  BlockSize,
  Document,
  Entry,
  Fold,
  Folds,
  Hit,
  KeptFold,
  KeptSize,
  KeptState,
  Message,
  Operation,
  Receipt,
  Revision,
  Sizes,
  StateChange,
  Tag,
  Thread,
} from './wire/vault'
export type {
  Dictionary,
  DictionaryFiles,
  DocumentPart,
  DocumentPicture,
  DocumentView,
  FoldsChange,
  NewDictionary,
  Page,
  Session as ServerSession,
  SizesChange,
  StateChanges,
  SyncFailure,
  Tree,
  WordsChange,
} from './wire/server'
export type {
  Activity,
  ActivityKind,
  AnswerActivity,
  AnswerEdits,
  AvailableModel,
  ChatCost,
  ChatMessage,
  ChangesClaim,
  ChangesSaved,
  CodeRun,
  CompactChatRequest,
  Compacted,
  Config as AIConfig,
  ConnectionStatus,
  ConnectionTestResult,
  ChatInfo,
  Conversation,
  Drawing,
  ImageRequest,
  Mark,
  MCPToolInfo,
  ModelSettings,
  NewPicture,
  OpenFile,
  Frame,
  Passage,
  PlacedMark,
  ProposedEdit,
  ProviderInfo,
  ProviderProtocol,
  ProviderProblem,
  Memory,
  Personal,
  PersonalChange,
  Remembered,
  ScreenSummary,
  Source,
  ModelCost,
  ModelChoice,
  ModelPrice,
  RunInfo,
  RunMessage,
  RunRequest,
  RunStarted,
  SearchBackendKind,
  SearchIndexEstimate,
  SearchIndexStatus,
  SearchSettingsView,
  SearchStatusResponse,
  TextChange,
  Picture,
  ServerCall,
  ServerInfo,
  ServerQuestion,
  Choice,
  FieldAnswer,
  OwnerAnswer,
  OwnerQuestion,
  QuestionField,
  QuestionFieldKind,
  ServerTool,
  Task,
  TaskList,
  TaskTools,
  PlanStep,
  StepStatus,
  UIAction,
} from './wire/ai'
export type { CanvasCall, CanvasEdit, CanvasResult, Shape, ShapeColor, ShapeKind } from './wire/tools'
