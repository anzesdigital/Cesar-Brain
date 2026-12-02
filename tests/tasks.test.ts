import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatDuration, taskDuration } from '../src/shared/tasks'
import { TaskStore } from '../src/main/tasks'

const MIN = 60_000
const count = { input: 10, output: 5, cacheRead: 100, cacheWrite: 2 }

describe('TaskStore', () => {
  let dir: string
  let now: number
  let store: TaskStore
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tareas-'))
    now = Date.UTC(2026, 11, 2, 9)
    store = new TaskStore(join(dir, 'tasks.json'), () => now)
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('times a task and leaves pauses out', async () => {
    await store.start('  Migrar pagos  ')
    now += 10 * MIN
    await store.pause()
    now += 30 * MIN
    expect(taskDuration(store.snapshot().active!, now)).toBe(10 * MIN)
    await store.resume()
    now += 5 * MIN
    await store.stop()
    const { active, history } = store.snapshot()
    expect(active).toBeUndefined()
    expect(history[0].name).toBe('Migrar pagos')
    expect(taskDuration(history[0], now + 99 * MIN)).toBe(15 * MIN)
  })

  it('stopping while paused does not count the pause', async () => {
    await store.start('x')
    now += 5 * MIN
    await store.pause()
    now += 60 * MIN
    await store.stop()
    expect(taskDuration(store.snapshot().history[0], now)).toBe(5 * MIN)
  })

  it('adds chat usage only to a running, unpaused task', async () => {
    expect(await store.addRun({ tokens: { cerebro: count }, costUsd: 1 })).toBe(false)
    await store.start('x')
    await store.addRun({ tokens: { cerebro: count, iris: count }, premium: 1.5, costUsd: 0.2 })
    await store.pause()
    expect(await store.addRun({ tokens: { cerebro: count }, costUsd: 1 })).toBe(false)
    const task = store.snapshot().active!
    expect(task.runs).toBe(1)
    expect(task.tokens).toEqual({ input: 20, output: 10, cacheRead: 200, cacheWrite: 4 })
    expect(task.premiumRequests).toBe(1.5)
    expect(task.costUsd).toBeCloseTo(0.2)
  })

  it('starting a task closes the one running', async () => {
    await store.start('a')
    now += MIN
    await store.start('b')
    const { active, history } = store.snapshot()
    expect(active?.name).toBe('b')
    expect(history.map((t) => t.name)).toEqual(['a'])
    await expect(store.start('   ')).rejects.toThrow()
  })

  it('keeps tasks across restarts, renames and removes', async () => {
    await store.start('a')
    await store.stop()
    await store.start('b')
    const reloaded = new TaskStore(join(dir, 'tasks.json'), () => now + 3 * MIN)
    await reloaded.load()
    const snap = reloaded.snapshot()
    expect(snap.active?.name).toBe('b')
    // The running timer keeps counting while the app was closed.
    expect(taskDuration(snap.active!, now + 3 * MIN)).toBe(3 * MIN)
    await reloaded.rename(snap.history[0].id, 'A')
    expect(reloaded.snapshot().history[0].name).toBe('A')
    await reloaded.remove(snap.active!.id)
    expect(reloaded.snapshot().active).toBeUndefined()
  })
})

describe('formatDuration', () => {
  it('shows hours only when needed', () => {
    expect(formatDuration(65_000)).toBe('1:05')
    expect(formatDuration(3_909_000)).toBe('1:05:09')
  })
})
