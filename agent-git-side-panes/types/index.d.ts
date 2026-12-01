export type AgentSnap = {
  id: string
  type: string
  description: string
  model?: string
  effort?: string
  tokens: number
  window?: number
  status: string
  startTime: number
  endTime?: number
}
export type GitFile = { code: string; path: string; add: number; del: number }
export type GitInfo = { isRepo: boolean; branch: string; root: string; files: GitFile[] }
export type SessionFile = { path: string; edits: number; last: number }

export type PrCheck = { name: string; state: 'pass' | 'fail' | 'pending' | 'skipped' }
export type PrDecision = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'REVIEW_REQUIRED' | 'NONE'
export type PrReview = { decision: PrDecision; reviewers: { login: string; state: string }[] }
export type PrInfo = {
  status: 'ok' | 'none' | 'no-gh' | 'error' | 'loading'
  number?: number
  title?: string
  url?: string
  isDraft?: boolean
  checks: PrCheck[]
  review: PrReview
  checkedAt: number
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    'side-panes': { agents: Shaped<AgentSnap[]>; git: Shaped<GitInfo>; files: Shaped<SessionFile[]>; pr: Shaped<PrInfo> }
  }
}
