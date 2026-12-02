/** Short results of long commands, for the chip, the notification and the brain. */

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
/** Most of a summary handed to the brain. */
export const SUMMARY_LIMIT = 4000
/** Lines kept in the live tail. */
export const TAIL_LINES = 40

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

function lines(text: string): string[] {
  return stripAnsi(text)
    .split(/\r?\n/)
    .map((l) => l.replace(/\r/g, '').trimEnd())
}

/** The last `count` non-empty lines. */
export function lastLines(text: string, count = TAIL_LINES): string {
  return lines(text)
    .filter((l) => l.trim())
    .slice(-count)
    .join('\n')
}

function clip(text: string, limit = SUMMARY_LIMIT): string {
  return text.length > limit ? `…${text.slice(-limit)}` : text
}

const MAVEN_DONE = /BUILD (SUCCESS|FAILURE)/
const MAVEN_KEY =
  /Tests run:|BUILD (SUCCESS|FAILURE)|\[ERROR\]|FAILURE!|<<< (FAILURE|ERROR)|Failed tests:|Tests in error:|COMPILATION ERROR/
const MAVEN_TOTALS = /Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)(?!.*in )/

export interface JobSummary {
  /** A few words for the chip and the notification (e.g. "3 tests fallan"). */
  headline: string
  /** What the brain gets. */
  text: string
}

/** Maven totals line (the last one, which covers the whole build). */
function mavenTotals(all: string[]): { run: number; failed: number; skipped: number } | undefined {
  for (let i = all.length - 1; i >= 0; i--) {
    const m = MAVEN_TOTALS.exec(all[i])
    if (m) return { run: Number(m[1]), failed: Number(m[2]) + Number(m[3]), skipped: Number(m[4]) }
  }
  return undefined
}

export function summarize(output: string, ok: boolean): JobSummary {
  const all = lines(output)
  if (all.some((l) => MAVEN_DONE.test(l))) return summarizeMaven(all, ok)
  const tail = lastLines(output)
  return { headline: ok ? 'terminó bien' : 'falló', text: clip(tail || '(sin salida)') }
}

function summarizeMaven(all: string[], ok: boolean): JobSummary {
  const seen = new Set<string>()
  const key: string[] = []
  for (const l of all) {
    if (!MAVEN_KEY.test(l) || seen.has(l)) continue
    seen.add(l)
    key.push(l)
  }
  // Errors usually repeat a lot: keep the first ones and the end.
  const picked = key.length > 80 ? [...key.slice(0, 50), '…', ...key.slice(-30)] : key
  const totals = mavenTotals(all)
  let headline = ok ? 'BUILD SUCCESS' : 'BUILD FAILURE'
  if (totals) {
    headline = totals.failed
      ? `${totals.failed} de ${totals.run} tests fallan`
      : `${totals.run} tests OK${totals.skipped ? `, ${totals.skipped} omitidos` : ''}`
  }
  // The end often explains a failure (plugin errors, stack traces); skip lines already listed.
  const tail = all
    .filter((l) => l.trim())
    .slice(-15)
    .filter((l) => !seen.has(l))
    .join('\n')
  const body = tail ? `${picked.join('\n')}\n\n--- final de la salida ---\n${tail}` : picked.join('\n')
  return { headline, text: clip(body) }
}

const FLAG_WITH_VALUE = /^-(pl|f|s|P|rf|t|o)$/

/** "mvn -q -pl core clean test -Dtest=Foo" -> "mvn clean test". */
export function shortLabel(command: string): string {
  const words = command.trim().split(/\s+/)
  const first = (words[0] ?? '').split(/[\\/]/).pop() ?? ''
  const kept = [first]
  for (let i = 1; i < words.length && kept.length < 4; i++) {
    const w = words[i]
    if (/^[;&|]/.test(w)) break
    if (FLAG_WITH_VALUE.test(w)) {
      i++
      continue
    }
    if (w.startsWith('-') || /[\\/=:"']/.test(w)) continue
    kept.push(w)
  }
  const label = kept.join(' ')
  return label.length > 40 ? `${label.slice(0, 39)}…` : label || command.slice(0, 40)
}
