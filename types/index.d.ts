export type Status =
  | 'created'
  | 'in_progress'
  | 'blocked'
  | 'completed'
  | 'cancelled'

export type Actor = 'ai' | 'user'

export type LinkKind = 'issue' | 'pr' | 'doc' | 'other'

export type TaskLink = { kind: LinkKind; url: string; title?: string }

export type HistoryEntry = { at: string; by: Actor; text: string }

export type Task = {
  id: string
  title: string
  description: string
  status: Status
  /** Set on a subtask; absent on a top-level task (an epic once it has children). */
  parentId?: string
  labels: string[]
  links: TaskLink[]
  /** Free note, e.g. why a task is blocked. */
  note: string
  history: HistoryEntry[]
  createdAt: string
  updatedAt: string
}

export type LabelDef = { name: string; color: string }

export type Data = { tasks: Task[]; labels: LabelDef[]; nextId: number }

export type UiState = {
  query: string
  /** 'all' or a Status. */
  status: string
  /** 'all' or a label name. */
  label: string
  /** Task id shown in the detail panel, '' for none. */
  selected: string
  /** Ids of collapsed epics. */
  collapsed: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'task-tracker': { data: Shaped<Data>; ui: Shaped<UiState> }
  }
}
