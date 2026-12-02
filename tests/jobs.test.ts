import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { JobInfo } from '../src/shared/types'
import { DEFAULT_JOB_PATTERNS, defaultJobSettings, jobsOf } from '../src/main/config'
import { isLongCommand, JobManager, resultText } from '../src/main/jobs/manager'
import { shortLabel, summarize } from '../src/main/jobs/summarize'
import type { CommandResult } from '../src/main/automations/runner'

describe('isLongCommand', () => {
  const long = (c: string): boolean => isLongCommand(c, DEFAULT_JOB_PATTERNS)

  it('catches builds and test suites', () => {
    expect(long('mvn test')).toBe(true)
    expect(long('mvn -q -pl core clean verify')).toBe(true)
    expect(long('./mvnw install -DskipTests')).toBe(true)
    expect(long('mvn.cmd test')).toBe(true)
    expect(long('cd core && mvn test')).toBe(true)
    expect(long('./gradlew build')).toBe(true)
    expect(long('npm test')).toBe(true)
    expect(long('npm run build')).toBe(true)
    expect(long('python -m pytest tests')).toBe(true)
    expect(long('dotnet test')).toBe(true)
  })

  it('lets quick commands through', () => {
    expect(long('mvn -v')).toBe(false)
    expect(long('mvn dependency:tree')).toBe(false)
    expect(long('git status')).toBe(false)
    expect(long('npm install')).toBe(false)
    expect(long('cat test.txt')).toBe(false)
  })

  it('skips broken patterns', () => {
    expect(isLongCommand('mvn test', ['(', 'mvn'])).toBe(true)
  })
})

describe('jobsOf', () => {
  it('falls back to defaults and drops bad regexes', () => {
    expect(jobsOf(undefined)).toEqual(defaultJobSettings())
    const parsed = jobsOf({ patterns: ['ok', '(', 3], autoContinue: true, timeoutMin: -1 })
    expect(parsed.patterns).toEqual(['ok'])
    expect(parsed.autoContinue).toBe(true)
    expect(parsed.timeoutMin).toBe(defaultJobSettings().timeoutMin)
  })
})

describe('summarize', () => {
  it('reads Maven totals', () => {
    const out = [
      '[INFO] Scanning for projects...',
      '\x1b[1;31m[ERROR]\x1b[m Tests run: 3, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.2 s <<< FAILURE! - in com.acme.FooTest',
      '[ERROR] com.acme.FooTest.bar  Time elapsed: 0.1 s  <<< FAILURE!',
      '[INFO] Downloading something',
      '[ERROR] Tests run: 120, Failures: 2, Errors: 1, Skipped: 4',
      '[INFO] BUILD FAILURE'
    ].join('\n')
    const s = summarize(out, false)
    expect(s.headline).toBe('3 de 120 tests fallan')
    expect(s.text).toContain('com.acme.FooTest.bar')
    expect(s.text).not.toContain('\x1b')
    // Key lines are not repeated in the tail.
    expect(s.text.match(/BUILD FAILURE/g)).toHaveLength(1)
  })

  it('reports a green Maven build', () => {
    const s = summarize('[INFO] Tests run: 10, Failures: 0, Errors: 0, Skipped: 1\n[INFO] BUILD SUCCESS', true)
    expect(s.headline).toBe('10 tests OK, 1 omitidos')
  })

  it('keeps the end of other output', () => {
    const out = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n')
    const s = summarize(out, true)
    expect(s.headline).toBe('terminó bien')
    expect(s.text).toContain('line 99')
    expect(s.text).not.toContain('line 10\n')
  })
})

describe('shortLabel', () => {
  it('keeps the command and its goals', () => {
    expect(shortLabel('mvn -q -pl core clean test -Dtest=Foo')).toBe('mvn clean test')
    expect(shortLabel('C:\\tools\\gradlew.bat build')).toBe('gradlew.bat build')
    expect(shortLabel('npm run test -- --watch=false')).toBe('npm run test')
  })
})

describe('JobManager', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'jobs-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  function setup(exec: (signal: AbortSignal, onData: (c: string) => void) => Promise<CommandResult>) {
    const updates: JobInfo[] = []
    const finished: Array<{ job: JobInfo; headline: string }> = []
    const manager = new JobManager({
      logsDir: dir,
      getSettings: () => ({ ...defaultJobSettings(), autoContinue: true }),
      events: {
        update: (job) => updates.push(job),
        removed: () => {},
        finished: (job, headline) => finished.push({ job, headline })
      },
      exec: (_cmd, _cwd, _timeout, signal, onData) => exec(signal, onData ?? (() => {}))
    })
    return { manager, updates, finished }
  }

  it('runs, logs and summarizes a job', async () => {
    const { manager, finished } = setup(async (_signal, onData) => {
      onData('hola\n')
      return { ok: true, output: 'hola' }
    })
    const job = manager.start({ conversationId: 'c1', agentId: 'cerebro', command: 'echo hola', cwd: dir })
    expect(job.status).toBe('running')
    expect(job.autoContinue).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(finished).toHaveLength(1)
    const done = manager.get(job.id)!
    expect(done.status).toBe('ok')
    expect(manager.list('c1')).toHaveLength(1)
    expect(manager.list('c2')).toHaveLength(0)
    const brief = manager.consume(job.id)
    // The chat gets one line; the brain gets paths, not the output.
    expect(brief.display).toBe('⚙ Trabajo #1 · echo hola: ✓ terminó bien')
    expect(brief.prompt).toContain('Comando: echo hola')
    expect(brief.prompt).toContain(done.summaryFile)
    expect(brief.prompt).toContain(done.logFile)
    // The output ("hola") is only in the files, not in the prompt.
    expect(brief.prompt.split('\n').some((l) => l.trim() === 'hola')).toBe(false)
    expect(manager.get(job.id)!.consumed).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(await readFile(done.logFile, 'utf8')).toContain('hola')
    expect(await readFile(done.summaryFile, 'utf8')).toContain('hola')
  })

  it('runs a real command and streams its output', async () => {
    const finished: JobInfo[] = []
    const manager = new JobManager({
      logsDir: dir,
      getSettings: defaultJobSettings,
      events: { update: () => {}, removed: () => {}, finished: (job) => finished.push(job) }
    })
    const job = manager.start({ conversationId: 'c1', agentId: 'cerebro', command: 'echo hola-real', cwd: dir })
    for (let i = 0; i < 100 && !finished.length; i++) await new Promise((r) => setTimeout(r, 100))
    expect(finished[0]?.status).toBe('ok')
    expect(manager.get(job.id)!.tail).toContain('hola-real')
  }, 15000)

  it('stops a running job', async () => {
    const { manager } = setup(
      (signal) =>
        new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ok: false, output: 'Detenido.' })))
    )
    const job = manager.start({ conversationId: 'c1', agentId: 'cerebro', command: 'sleep', cwd: dir })
    manager.stop(job.id)
    await new Promise((r) => setTimeout(r, 20))
    expect(manager.get(job.id)!.status).toBe('stopped')
    expect(resultText(manager.get(job.id)!)).toContain('detenido')
  })
})
