import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { JobInfo } from '../src/shared/types'
import { agentsForCommand, BrainOrchestrator, delegateInstead, reposOfCommand } from '../src/main/brain/orchestrator'
import { PermissionGate } from '../src/main/brain/permissions'
import type { BrainProvider, RunSink } from '../src/main/brain/providers/types'
import type { AgentRecord } from '../src/main/brain/registry'
import { ConversationStore } from '../src/main/brain/sessions'
import { UsageStore } from '../src/main/brain/usage'
import { defaultConfig, type AppConfig } from '../src/main/config'
import { emptyCatalog } from '../src/main/mcp'

function agent(id: string, spec: { tools?: string[]; repos?: string[] } = {}, disabled = false): AgentRecord {
  return {
    info: { id, name: id.toUpperCase(), disabled },
    spec: { description: '', prompt: '', mcp: [], ...spec }
  } as unknown as AgentRecord
}

const repos = [
  { name: 'core', path: 'C:/src/core', write: true },
  { name: 'web', path: 'C:/src/web', write: false }
]

describe('which agents could run a command', () => {
  it('finds the repo from the cwd or from the command line', () => {
    expect(reposOfCommand('mvn test', 'C:\\src\\core\\module', repos).map((r) => r.name)).toEqual(['core'])
    expect(reposOfCommand('cd C:\\src\\web && npm test', undefined, repos).map((r) => r.name)).toEqual(['web'])
    expect(reposOfCommand('git status', undefined, repos)).toEqual([])
  })

  it('keeps agents that are on, have commands and have the repo', () => {
    const team = [
      agent('backend', { tools: ['Bash', 'Read'], repos: ['core'] }),
      agent('todo'),
      agent('lector', { tools: ['Read'] }),
      agent('apagado', { tools: ['Bash'] }, true)
    ]
    expect(agentsForCommand(team, [repos[0]]).map((a) => a.info.id)).toEqual(['backend', 'todo'])
    expect(agentsForCommand(team, [repos[1]]).map((a) => a.info.id)).toEqual(['todo'])
  })

  it('lets the brain run it only when no agent can', () => {
    expect(delegateInstead('mvn test', 'C:/src/core', [agent('backend', { tools: ['Bash'], repos: ['core'] })], repos)).toContain(
      'BACKEND (backend)'
    )
    // No agent with commands, or none with that repo: the brain does it.
    expect(delegateInstead('mvn test', 'C:/src/core', [agent('lector', { tools: ['Read'] })], repos)).toBeUndefined()
    expect(delegateInstead('npm test', 'C:/src/web', [agent('backend', { tools: ['Bash'], repos: ['core'] })], repos)).toBeUndefined()
  })
})

describe('the brain and background jobs', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'delegar-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function runWith(agents: AgentRecord[]) {
    const started: string[] = []
    const answers: Record<string, string> = {}
    const shell: Record<string, boolean | string> = {}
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
        // A plain shell command from the brain follows the same rule; "todo" mode skips the prompt.
        shell.cerebro = await sink.authorize('cerebro', 'Bash', { command: 'git status' })
        return { text: 'ok', failed: false, tokens: {} }
      }
    } as unknown as BrainProvider
    const config: AppConfig = { ...defaultConfig(), permissions: { mode: 'todo', allow: [], deny: [] } }

    const sessions = new ConversationStore(join(dir, 'conv'))
    await sessions.load()
    const brain = new BrainOrchestrator(
      {
        workspaceDir: dir,
        brainPromptFile: join(dir, 'brain.md'),
        memoryFile: join(dir, 'memoria.md'),
        readableDirs: [],
        getAgents: () => agents,
        getMcp: emptyCatalog,
        getConfig: () => config,
        getProvider: () => provider,
        usage: new UsageStore(join(dir, 'usage.json')),
        jobs: {
          start: (req) => {
            started.push(req.agentId)
            return { id: String(started.length), label: 'mvn test' } as JobInfo
          },
          statusText: () => ''
        }
      },
      sessions,
      new PermissionGate(() => undefined),
      { thought: () => {}, delta: () => {}, message: () => {}, busy: () => {}, usage: () => {} }
    )
    await brain.run('corre los tests', [])
    return { started, answers, shell }
  }

  it('sends the brain to an agent that can run the command', async () => {
    const { started, answers, shell } = await runWith([agent('backend', { tools: ['Bash'] })])
    expect(answers.cerebro).toMatch(/^error: Hay agentes que pueden ejecutar esto: BACKEND/)
    expect(answers.backend).toContain('lanzado')
    expect(started).toEqual(['backend'])
    expect(shell.cerebro).toMatch(/Delega el encargo/)
  })

  it('lets the brain run it when no agent can', async () => {
    const { started, shell } = await runWith([agent('lector', { tools: ['Read'] })])
    expect(started).toEqual(['cerebro', 'backend'])
    expect(shell.cerebro).toBe(true)
  })
})
