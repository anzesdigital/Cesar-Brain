import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { JobInfo } from '../src/shared/types'
import { BrainOrchestrator } from '../src/main/brain/orchestrator'
import { PermissionGate } from '../src/main/brain/permissions'
import type { BrainProvider, RunSink } from '../src/main/brain/providers/types'
import { ConversationStore } from '../src/main/brain/sessions'
import { UsageStore } from '../src/main/brain/usage'
import { defaultConfig } from '../src/main/config'
import { emptyCatalog } from '../src/main/mcp'

describe('background jobs keep the delegation rule', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'delegar-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('refuses run_background from the brain and lets an agent use it', async () => {
    const started: string[] = []
    const answers: Record<string, string> = {}
    // A provider that, during one run, tries to launch the same command as the brain and as an agent.
    const provider = {
      id: 'claude',
      delegationText: () => '',
      runAgent: async () => ({ text: '', failed: false, tokens: {} }),
      auth: async () => ({ provider: 'claude', ready: true, detail: '' }),
      run: async (_req: unknown, sink: RunSink) => {
        for (const who of ['cerebro', 'backend']) {
          try {
            answers[who] = await sink.startJob!(who, { command: 'mvn test', cwd: dir })
          } catch (err) {
            answers[who] = `error: ${(err as Error).message}`
          }
        }
        return { text: 'ok', failed: false, tokens: {} }
      }
    } as unknown as BrainProvider

    const sessions = new ConversationStore(join(dir, 'conv'))
    await sessions.load()
    const usage = new UsageStore(join(dir, 'usage.json'))
    const brain = new BrainOrchestrator(
      {
        workspaceDir: dir,
        brainPromptFile: join(dir, 'brain.md'),
        memoryFile: join(dir, 'memoria.md'),
        readableDirs: [],
        getAgents: () => [],
        getMcp: emptyCatalog,
        getConfig: defaultConfig,
        getProvider: () => provider,
        usage,
        jobs: {
          start: (req) => {
            started.push(req.agentId)
            return { id: '1', label: 'mvn test' } as JobInfo
          },
          statusText: () => ''
        }
      },
      sessions,
      new PermissionGate(() => undefined),
      { thought: () => {}, delta: () => {}, message: () => {}, busy: () => {}, usage: () => {} }
    )

    await brain.run('corre los tests', [])

    expect(answers.cerebro).toMatch(/^error: el Cerebro no ejecuta comandos/)
    expect(answers.backend).toContain('Trabajo #1 lanzado')
    expect(started).toEqual(['backend'])
  })
})
