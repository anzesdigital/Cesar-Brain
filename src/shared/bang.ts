/** `!command` or `!@repo command` typed in the input: run it in the background, without the brain. */
export interface BangCommand {
  command: string
  /** Configured repo to run it in; absent = the workspace. */
  repo?: string
}

/**
 * undefined when the text is a normal message. `{ command: '' }` when it starts
 * with `!` but has nothing to run, so the input can say so instead of sending it.
 */
export function parseBang(text: string): BangCommand | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith('!')) return undefined
  const rest = trimmed.slice(1).trim()
  const repo = /^@([A-Za-z0-9_-]+)\s*([\s\S]*)$/.exec(rest)
  if (repo) return { repo: repo[1], command: repo[2].trim() }
  return { command: rest }
}
