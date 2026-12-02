import { describe, expect, it } from 'vitest'
import { parseBang } from '../src/shared/bang'
import { pickFreeModel } from '../src/main/brain/providers/copilot'

describe('pickFreeModel', () => {
  const models = [
    { id: 'claude-sonnet', name: 'Claude Sonnet', billing: { multiplier: 1 } },
    { id: 'gpt-mini', name: 'GPT mini', billing: { multiplier: 0 }, capabilities: { limits: { max_context_window_tokens: 128_000 } } },
    { id: 'gpt-big', name: 'GPT big', billing: { multiplier: 0 }, capabilities: { limits: { max_context_window_tokens: 200_000 } } },
    { id: 'gpt-off', name: 'GPT off', billing: { multiplier: 0 }, policy: { state: 'disabled' } },
    { id: 'unknown', name: 'Sin precio' }
  ]

  it('picks the no-cost model with the largest context', () => {
    expect(pickFreeModel(models)).toEqual({ id: 'gpt-big', name: 'GPT big' })
  })

  it('honours the configured model when it is free', () => {
    expect(pickFreeModel(models, 'gpt-mini')?.id).toBe('gpt-mini')
    // A paid or disabled preference is ignored: it would cost, or fail.
    expect(pickFreeModel(models, 'claude-sonnet')?.id).toBe('gpt-big')
    expect(pickFreeModel(models, 'gpt-off')?.id).toBe('gpt-big')
  })

  it('has nothing to offer without free models', () => {
    expect(pickFreeModel([models[0], models[4]])).toBeUndefined()
  })
})

describe('parseBang', () => {
  it('reads commands and an optional repo', () => {
    expect(parseBang('!mvn test')).toEqual({ command: 'mvn test' })
    expect(parseBang('  ! cd core && mvn test ')).toEqual({ command: 'cd core && mvn test' })
    expect(parseBang('!@core mvn -q test')).toEqual({ repo: 'core', command: 'mvn -q test' })
  })

  it('leaves normal messages alone and flags an empty command', () => {
    expect(parseBang('corre los tests!')).toBeUndefined()
    expect(parseBang('!')).toEqual({ command: '' })
    expect(parseBang('!@core')).toEqual({ repo: 'core', command: '' })
  })
})
