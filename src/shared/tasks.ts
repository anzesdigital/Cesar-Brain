import type { TokenCount } from './types'

/** A task timed by hand, with what the brain spent on it from the chat. */
export interface TaskRecord {
  id: string
  name: string
  startedAt: number
  endedAt?: number
  /** Set while paused. */
  pausedAt?: number
  /** Time spent paused before the current pause. */
  pausedMs: number
  /** Chat messages answered while it ran. */
  runs: number
  tokens: TokenCount
  premiumRequests: number
  costUsd: number
}

export interface TasksSnapshot {
  active?: TaskRecord
  /** Finished tasks, newest first. */
  history: TaskRecord[]
}

/** Time worked on the task, pauses left out. */
export function taskDuration(task: TaskRecord, now: number): number {
  const end = task.endedAt ?? now
  const pausedNow = task.pausedAt !== undefined ? end - task.pausedAt : 0
  return Math.max(0, end - task.startedAt - task.pausedMs - pausedNow)
}

/** 1:05:09 / 5:09 */
export function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}
