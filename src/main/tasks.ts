import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { TaskRecord, TasksSnapshot } from '@shared/tasks'
import type { TokenCount } from '@shared/types'
import { addCount, emptyCount } from './brain/usage'

const KEEP_TASKS = 500

/** What one chat message cost, as handed to the active task. */
export interface RunUsage {
  tokens: Record<string, TokenCount>
  premium?: number
  costUsd: number
}

/** Tasks timed by hand: one may be running, the rest are history. Kept in tasks.json. */
export class TaskStore {
  private data: TasksSnapshot = { history: [] }

  constructor(
    private file: string,
    private now: () => number = () => Date.now()
  ) {}

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as Partial<TasksSnapshot>
      this.data = { active: parsed.active, history: Array.isArray(parsed.history) ? parsed.history : [] }
    } catch {
      this.data = { history: [] }
    }
  }

  snapshot(): TasksSnapshot {
    return structuredClone(this.data)
  }

  /** Starts a task; one already running is stopped first. */
  async start(name: string): Promise<void> {
    const clean = name.trim().slice(0, 120)
    if (!clean) throw new Error('Ponle un nombre a la tarea.')
    this.finishActive()
    this.data.active = {
      id: randomUUID(),
      name: clean,
      startedAt: this.now(),
      pausedMs: 0,
      runs: 0,
      tokens: emptyCount(),
      premiumRequests: 0,
      costUsd: 0
    }
    await this.save()
  }

  async stop(): Promise<void> {
    if (!this.data.active) return
    this.finishActive()
    await this.save()
  }

  async pause(): Promise<void> {
    const task = this.data.active
    if (!task || task.pausedAt !== undefined) return
    task.pausedAt = this.now()
    await this.save()
  }

  async resume(): Promise<void> {
    const task = this.data.active
    if (!task || task.pausedAt === undefined) return
    task.pausedMs += this.now() - task.pausedAt
    task.pausedAt = undefined
    await this.save()
  }

  async rename(id: string, name: string): Promise<void> {
    const clean = name.trim().slice(0, 120)
    const task = this.find(id)
    if (!task || !clean) return
    task.name = clean
    await this.save()
  }

  async remove(id: string): Promise<void> {
    if (this.data.active?.id === id) this.data.active = undefined
    this.data.history = this.data.history.filter((t) => t.id !== id)
    await this.save()
  }

  /** Adds one chat message to the running task. Returns false when nothing was counted. */
  async addRun(usage: RunUsage): Promise<boolean> {
    const task = this.data.active
    if (!task || task.pausedAt !== undefined) return false
    task.runs += 1
    for (const count of Object.values(usage.tokens)) task.tokens = addCount(task.tokens, count)
    task.premiumRequests += usage.premium && usage.premium > 0 ? usage.premium : 0
    task.costUsd += usage.costUsd > 0 ? usage.costUsd : 0
    await this.save()
    return true
  }

  private find(id: string): TaskRecord | undefined {
    return this.data.active?.id === id ? this.data.active : this.data.history.find((t) => t.id === id)
  }

  private finishActive(): void {
    const task = this.data.active
    if (!task) return
    const now = this.now()
    // A pause still open ends with the task.
    if (task.pausedAt !== undefined) {
      task.pausedMs += now - task.pausedAt
      task.pausedAt = undefined
    }
    task.endedAt = now
    this.data.history = [task, ...this.data.history].slice(0, KEEP_TASKS)
    this.data.active = undefined
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    await writeFile(tmp, JSON.stringify(this.data), 'utf8')
    await rename(tmp, this.file)
  }
}
