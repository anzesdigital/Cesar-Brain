import { useEffect, useRef, useState } from 'react'
import { formatDuration, taskDuration, type TaskRecord } from '@shared/tasks'
import { useStore } from '../store'

/** Past this, the chip asks to be looked at: maybe the timer was left running. */
const LONG_TASK_MS = 4 * 3600_000

function freshTokens(t: TaskRecord): number {
  return t.tokens.input + t.tokens.output + t.tokens.cacheWrite
}

function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString('es', { maximumFractionDigits: 1 })} M`
  if (n >= 1_000) return `${(n / 1_000).toLocaleString('es', { maximumFractionDigits: n >= 100_000 ? 0 : 1 })} k`
  return String(Math.round(n))
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/** Header control: start a named task, then see its time and pause or stop it. */
export function TaskTimerButton() {
  const active = useStore((s) => s.tasks?.active)
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const now = useNow(Boolean(active && active.pausedAt === undefined))

  // Clicking elsewhere closes the popover.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const run = (fn: () => Promise<void>) => async (): Promise<void> => {
    setError('')
    try {
      await fn()
    } catch (err) {
      setError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  const start = run(async () => {
    await window.brain.startTask(name)
    setName('')
    setOpen(false)
  })

  const paused = active?.pausedAt !== undefined
  const elapsed = active ? taskDuration(active, paused ? (active.pausedAt ?? now) : now) : 0
  const long = elapsed > LONG_TASK_MS

  return (
    <div className="task-timer" ref={box}>
      <button
        type="button"
        className={`btn-ghost task-chip${active ? ' task-chip-on' : ''}${paused ? ' task-chip-paused' : ''}${long ? ' task-chip-long' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={active ? `Tarea: ${active.name}${paused ? ' (en pausa)' : ''}` : 'Medir una tarea'}
      >
        ⏱{' '}
        {active ? (
          <>
            <span className="task-chip-name">{active.name}</span> · <span className="task-chip-time">{formatDuration(elapsed)}</span>
          </>
        ) : (
          'Tarea'
        )}
      </button>

      {open && (
        <div className="task-pop" role="dialog" aria-label={active ? 'Tarea en curso' : 'Empezar una tarea'}>
          {active ? (
            <>
              <p className="task-pop-title">
                <strong>{active.name}</strong>
                {paused && <span className="task-paused-tag">en pausa</span>}
              </p>
              <dl className="task-stats">
                <div>
                  <dt>Tiempo</dt>
                  <dd>{formatDuration(elapsed)}</dd>
                </div>
                <div>
                  <dt>Encargos</dt>
                  <dd>{active.runs}</dd>
                </div>
                <div>
                  <dt>Tokens</dt>
                  <dd>{compact(freshTokens(active))}</dd>
                </div>
                {active.premiumRequests > 0 && (
                  <div>
                    <dt>Premium</dt>
                    <dd>{active.premiumRequests.toLocaleString('es', { maximumFractionDigits: 2 })}</dd>
                  </div>
                )}
              </dl>
              {long && <p className="modal-note">Lleva más de 4 horas: ¿se te olvidó pararla?</p>}
              <div className="task-pop-actions">
                {paused ? (
                  <button type="button" className="btn-ghost" onClick={() => void run(() => window.brain.resumeTask())()}>
                    ▶ Seguir
                  </button>
                ) : (
                  <button type="button" className="btn-ghost" onClick={() => void run(() => window.brain.pauseTask())()}>
                    ⏸ Pausar
                  </button>
                )}
                <button
                  type="button"
                  className="btn-stop"
                  onClick={() =>
                    void run(async () => {
                      await window.brain.stopTask()
                      setOpen(false)
                    })()
                  }
                >
                  ■ Parar
                </button>
              </div>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void start()
              }}
            >
              <label htmlFor="task-name">¿En qué vas a trabajar?</label>
              <input
                id="task-name"
                autoFocus
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
                placeholder="p. ej. Migrar servicio de pagos"
              />
              <p className="modal-note">Cuenta el tiempo y lo que gasta el Cerebro en el chat hasta que la pares.</p>
              <div className="task-pop-actions">
                <button type="submit" className="btn-primary" disabled={!name.trim()}>
                  Empezar
                </button>
              </div>
            </form>
          )}
          {error && <p className="inputbar-error">{error}</p>}
        </div>
      )}
    </div>
  )
}

/** "Tareas" in the usage panel: the running task and the finished ones. */
export function TasksSection() {
  const tasks = useStore((s) => s.tasks)
  const now = useNow(Boolean(tasks?.active && tasks.active.pausedAt === undefined))
  const [editing, setEditing] = useState<string>()
  const list = [...(tasks?.active ? [tasks.active] : []), ...(tasks?.history ?? [])]
  if (!list.length) {
    return (
      <p className="modal-note">
        Aún no has medido ninguna tarea. Usa el botón ⏱ Tarea de arriba para empezar a medir.
      </p>
    )
  }
  const withPremium = list.some((t) => t.premiumRequests > 0)
  const withCost = list.some((t) => t.costUsd > 0)

  return (
    <div className="usage-table task-table">
      <table>
        <thead>
          <tr>
            <th>Tarea</th>
            <th>Fecha</th>
            <th>Duración</th>
            <th>Encargos</th>
            <th>Tokens</th>
            {withPremium && <th>Premium</th>}
            {withCost && <th>Coste</th>}
            <th aria-label="Acciones" />
          </tr>
        </thead>
        <tbody>
          {list.map((t) => {
            const running = t.id === tasks?.active?.id
            const at = running && t.pausedAt !== undefined ? t.pausedAt : now
            return (
              <tr key={t.id} className={running ? 'task-row-active' : undefined}>
                <th>
                  {editing === t.id ? (
                    <input
                      autoFocus
                      defaultValue={t.name}
                      maxLength={120}
                      aria-label="Nombre de la tarea"
                      onBlur={(e) => {
                        setEditing(undefined)
                        if (e.target.value.trim() && e.target.value !== t.name) void window.brain.renameTask(t.id, e.target.value)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                        if (e.key === 'Escape') setEditing(undefined)
                      }}
                    />
                  ) : (
                    <span onDoubleClick={() => setEditing(t.id)} title="Doble clic para renombrar">
                      {t.name}
                      {running && <em className="task-running"> · {t.pausedAt !== undefined ? 'en pausa' : 'en curso'}</em>}
                    </span>
                  )}
                </th>
                <td>
                  {new Date(t.startedAt).toLocaleDateString('es', { day: 'numeric', month: 'short' })}{' '}
                  {new Date(t.startedAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}
                </td>
                <td>{formatDuration(taskDuration(t, at))}</td>
                <td>{t.runs}</td>
                <td>{compact(freshTokens(t))}</td>
                {withPremium && <td>{t.premiumRequests.toLocaleString('es', { maximumFractionDigits: 2 })}</td>}
                {withCost && (
                  <td>{t.costUsd.toLocaleString('es', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })}</td>
                )}
                <td>
                  <button
                    type="button"
                    className="link-button task-remove"
                    aria-label={`Borrar ${t.name}`}
                    title="Borrar"
                    onClick={() => void window.brain.removeTask(t.id)}
                  >
                    ×
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="modal-note">
        Solo cuenta lo que pides en el chat mientras la tarea corre (no las automatizaciones ni el tiempo en pausa). Tokens
        nuevos: entrada, salida y caché escrita.
      </p>
    </div>
  )
}
