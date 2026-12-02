import { useEffect, useMemo, useState } from 'react'
import { BRAIN_ID, type AgentInfo, type PremiumAudit, type TokenCount, type UsageDay, type UsageLimit, type UsageSnapshot } from '@shared/types'
import { useStore } from '../store'
import { TasksSection } from './TaskTimer'

const RANGES = [7, 14, 30] as const

/** What the chart and the table count. */
type Metric = 'tokens' | 'premium'
/** Agents that get their own colour; the rest are drawn together as "Otros". */
const MAX_SERIES = 7
const OTHER_ID = '__otros'

interface Series {
  id: string
  name: string
  /** CSS variable holding the series colour. */
  color: string
}

interface Column {
  date: string
  day?: UsageDay
  values: number[]
  total: number
}

const EMPTY: TokenCount = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

/** Tokens the model actually processed fresh; cache reads are shown apart. */
function fresh(count: TokenCount): number {
  return count.input + count.output + count.cacheWrite
}

function add(a: TokenCount, b: TokenCount): TokenCount {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite
  }
}

export function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString('es', { maximumFractionDigits: 1 })} M`
  if (n >= 1_000) return `${(n / 1_000).toLocaleString('es', { maximumFractionDigits: n >= 100_000 ? 0 : 1 })} k`
  return String(Math.round(n))
}

function dayKey(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function lastDates(count: number): string[] {
  const today = new Date()
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (count - 1 - i))
    return dayKey(d)
  })
}

function longDate(key: string): string {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' })
}

/** Rounds a maximum up to 1, 2 or 5 times a power of ten. */
function niceMax(value: number): number {
  if (value <= 0) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  const step = [1, 2, 5, 10].find((s) => s * power >= value) ?? 10
  return step * power
}

function untilReset(resetsAt: number, now: number, estimated = false): string {
  const minutes = Math.round((resetsAt - now) / 60000)
  if (minutes <= 0) return 'se renueva ya'
  const approx = estimated ? ' (aprox.)' : ''
  if (minutes < 60) return `se renueva en ${minutes} min${approx}`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `se renueva en ${hours} h ${minutes % 60} min${approx}`
  // Far away: the date says more than the countdown.
  const date = new Date(resetsAt).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' })
  return `se renueva el ${date}${approx} · en ${Math.floor(hours / 24)} d ${hours % 24} h`
}

/** Premium requests by agent; older days only have the total, which goes to the brain. */
/** Premium requests of a day: what the quota rose when it was followed, else the per-run figure. */
function dayPremium(day: UsageDay | undefined): number {
  return day?.premiumMeasured ?? day?.premiumRequests ?? 0
}

/**
 * Premium requests by agent. The split comes from the runs and is scaled to the
 * day's real total; older days only have the total, which goes to the brain.
 */
function premiumOf(day: UsageDay | undefined): Record<string, number> {
  if (!day) return {}
  const total = dayPremium(day)
  const split = day.premiumByAgent ?? {}
  const sum = Object.values(split).reduce((a, b) => a + b, 0)
  if (sum > 0) return Object.fromEntries(Object.entries(split).map(([id, v]) => [id, (v / sum) * total]))
  return total ? { [BRAIN_ID]: total } : {}
}

function premiumFor(day: UsageDay | undefined, series: Series, own: Set<string>): number {
  const byAgent = premiumOf(day)
  if (series.id !== OTHER_ID) return byAgent[series.id] ?? 0
  return Object.entries(byAgent)
    .filter(([id]) => !own.has(id))
    .reduce((sum, [, v]) => sum + v, 0)
}

function formatPremium(n: number): string {
  return n.toLocaleString('es', { maximumFractionDigits: n < 10 ? 2 : 1 })
}

/** Fixed colour order: the brain first, then agents by id, so a colour stays with its agent. */
function buildSeries(agents: AgentInfo[], days: UsageDay[]): Series[] {
  const names = new Map<string, string>([[BRAIN_ID, 'Cerebro'], ...agents.map((a) => [a.id, a.name] as [string, string])])
  const seen = new Set<string>(days.flatMap((d) => [...Object.keys(d.agents), ...Object.keys(premiumOf(d))]))
  const ids = [BRAIN_ID, ...[...new Set([...agents.map((a) => a.id), ...seen])].filter((id) => id !== BRAIN_ID).sort()]
  const series = ids.slice(0, MAX_SERIES).map((id, i) => ({
    id,
    name: names.get(id) ?? id,
    color: `var(--series-${i + 1})`
  }))
  if (ids.length > MAX_SERIES) series.push({ id: OTHER_ID, name: 'Otros', color: 'var(--series-other)' })
  return series
}

function countFor(day: UsageDay | undefined, series: Series, own: Set<string>): TokenCount {
  if (!day) return EMPTY
  if (series.id !== OTHER_ID) return day.agents[series.id] ?? EMPTY
  return Object.entries(day.agents)
    .filter(([id]) => !own.has(id))
    .reduce((sum, [, count]) => add(sum, count), EMPTY)
}

/** Used and allowed of a counted limit; older readings only had them in the label ("538 de 3000"). */
function countsOf(limit: UsageLimit): { used: number; total: number } | undefined {
  if (limit.total && limit.used !== undefined) return { used: limit.used, total: limit.total }
  const m = /\((\d+) de (\d+)/.exec(limit.label)
  return m && Number(m[2]) > 0 ? { used: Number(m[1]), total: Number(m[2]) } : undefined
}

function Meter({ limit, now }: { limit: UsageLimit; now: number }) {
  const counts = countsOf(limit)
  // A window whose reset time has passed is empty again, whatever was last read.
  // Counted limits (premium requests) always show the last count read: it is the real figure.
  const expired = !counts && limit.resetsAt !== undefined && limit.resetsAt <= now
  const raw = counts ? (counts.used / counts.total) * 100 : limit.percent
  const percent = expired ? 0 : Math.min(100, Math.round(raw))
  const level = percent >= 95 ? 'critical' : percent >= 80 ? 'warn' : 'ok'
  return (
    <div className="meter">
      <div className="meter-head">
        <span>{limit.label}</span>
        <strong>
          {level === 'critical' && <span className="meter-flag meter-flag-critical">▲ al límite</span>}
          {level === 'warn' && <span className="meter-flag meter-flag-warn">▲ casi lleno</span>}
          {percent} %
        </strong>
      </div>
      <div
        className="meter-track"
        role="meter"
        aria-label={limit.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className={`meter-fill meter-${level}`} style={{ width: `${percent}%` }} />
      </div>
      {limit.resetsAt !== undefined && limit.resetsAt > now && (
        <p className="meter-note">{untilReset(limit.resetsAt, now, limit.resetEstimated)}</p>
      )}
    </div>
  )
}

/** Last Copilot runs: what each one spent according to the quota, against the estimate. */
function PremiumAuditTable({ audit }: { audit: PremiumAudit[] }) {
  return (
    <details className="usage-table">
      <summary>Gasto por encargo (últimos {audit.length})</summary>
      <table>
        <thead>
          <tr>
            <th>Cuándo</th>
            <th>Origen</th>
            <th>Modelo</th>
            <th title="Lo que bajó la cuota de GitHub durante el encargo">Real</th>
            <th title="Multiplicador de las llamadas facturables">Estimado</th>
          </tr>
        </thead>
        <tbody>
          {audit.map((a) => (
            <tr key={a.ts}>
              <th>
                {new Date(a.ts).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                {a.failed ? ' · falló' : ''}
              </th>
              <td>{a.source}</td>
              <td>{a.model ?? '—'}</td>
              <td>{a.real !== undefined ? formatPremium(a.real) : '—'}</td>
              <td>{formatPremium(a.estimate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="modal-note">
        «Real» es lo que subió el contador de GitHub entre el principio y el final del encargo. Si GitHub apunta el cargo
        más tarde, aparece como 0 aquí pero sí se suma al día (los días siguen la cuota en cada lectura).
      </p>
    </details>
  )
}

/** Copilot's monthly count covers the whole account; say how much of it was this app. */
function PremiumSplit({ usage }: { usage: UsageSnapshot }) {
  const limit = usage.limits.find((l) => l.id === 'premium')
  const counts = limit && countsOf(limit)
  if (!limit || !counts) return null
  // The cycle started a month before the reset (the 1st when the date is estimated).
  const reset = limit.resetsAt ? new Date(limit.resetsAt) : undefined
  const start = reset ? new Date(reset.getFullYear(), reset.getMonth() - 1, reset.getDate()) : undefined
  const from = start ? dayKey(start) : ''
  const app = usage.days.filter((d) => d.date >= from).reduce((sum, d) => sum + dayPremium(d), 0)
  const outside = Math.max(0, counts.used - app)
  return (
    <p className="modal-note">
      De las {counts.used} de este ciclo{start ? ` (desde el ${start.toLocaleDateString('es', { day: 'numeric', month: 'short' })})` : ''}:{' '}
      <strong>{formatPremium(app)}</strong> con esta app y <strong>{formatPremium(outside)}</strong> fuera de ella (VS Code, web, CLI…).
      Los días anteriores a la versión que mide por cuota pueden estar inflados.
    </p>
  )
}

function Limits({ usage, now }: { usage: UsageSnapshot; now: number }) {
  const copilot = usage.limitsProvider === 'copilot'
  if (usage.limitsAvailable === false) {
    return (
      <p className="modal-note">
        {copilot
          ? 'Tu plan de Copilot no tiene límite de premium requests.'
          : 'Esta cuenta usa clave de API: no tiene límites de plan, se paga por uso.'}
      </p>
    )
  }
  if (usage.limits.length === 0) {
    return <p className="modal-note">Aún no hay datos. Aparecen después del primer encargo al Cerebro.</p>
  }
  return (
    <>
      {usage.limits.map((limit) => (
        <Meter key={limit.id} limit={limit} now={now} />
      ))}
      {copilot && <PremiumSplit usage={usage} />}
      {usage.limitsAt && (
        <p className="modal-note">
          Leído a las {new Date(usage.limitsAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}. Incluye
          todo lo que gastas con tu cuenta de {copilot ? 'GitHub Copilot' : 'Claude'}, no solo esta app.
        </p>
      )}
    </>
  )
}

function Chart({
  columns,
  series,
  metric,
  selected,
  onSelect
}: {
  columns: Column[]
  series: Series[]
  metric: Metric
  /** Date picked to see its breakdown. */
  selected?: string
  onSelect(date: string | undefined): void
}) {
  const [hover, setHover] = useState<number>()
  const format = metric === 'premium' ? formatPremium : compact
  const unit = metric === 'premium' ? 'premium requests' : 'tokens'
  const top = Math.max(...columns.map((c) => c.total))
  const max = metric === 'premium' && top <= 1 ? 1 : niceMax(top)
  const labelEvery = columns.length > 14 ? 5 : columns.length > 7 ? 2 : 1
  const active = hover === undefined ? undefined : columns[hover]

  return (
    <div className="chart">
      <div className="chart-axis" aria-hidden="true">
        <span>{format(max)}</span>
        <span>{format(max / 2)}</span>
        <span>0</span>
      </div>
      <div className="chart-plot" onMouseLeave={() => setHover(undefined)}>
        <div className="chart-grid" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        {columns.map((column, i) => (
          <button
            type="button"
            key={column.date}
            className={`chart-col${hover === i ? ' chart-col-active' : ''}${selected === column.date ? ' chart-col-selected' : ''}`}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(undefined)}
            onClick={() => onSelect(selected === column.date ? undefined : column.date)}
            aria-pressed={selected === column.date}
            aria-label={`${longDate(column.date)}: ${format(column.total)} ${unit}. Ver desglose por agente`}
          >
            <span className="chart-stack">
              {series.map((s, k) =>
                column.values[k] > 0 ? (
                  <span
                    key={s.id}
                    className="chart-seg"
                    style={{ height: `${(column.values[k] / max) * 100}%`, background: s.color }}
                  />
                ) : null
              )}
            </span>
            <span className="chart-tick">{(columns.length - 1 - i) % labelEvery === 0 ? Number(column.date.slice(8)) : ''}</span>
          </button>
        ))}
        {active && hover !== undefined && (
          <div
            className="chart-tip"
            style={
              hover < columns.length / 2
                ? { left: `${((hover + 1) / columns.length) * 100}%` }
                : { right: `${((columns.length - hover) / columns.length) * 100}%` }
            }
          >
            <strong>{longDate(active.date)}</strong>
            {active.total === 0 ? (
              <p>Sin actividad</p>
            ) : (
              <>
                {series.map((s, k) =>
                  active.values[k] > 0 ? (
                    <p key={s.id}>
                      <i style={{ background: s.color }} />
                      <span>{s.name}</span>
                      <b>{format(active.values[k])}</b>
                    </p>
                  ) : null
                )}
                <p className="chart-tip-total">
                  <span>Total</span>
                  <b>{format(active.total)}</b>
                </p>
                <p className="chart-tip-note">
                  {active.day?.runs ?? 0} {active.day?.runs === 1 ? 'encargo' : 'encargos'} · clic para ver el desglose
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function UsagePanel({ onClose }: { onClose: () => void }) {
  const usage = useStore((s) => s.usage)
  const agents = useStore((s) => s.agents)
  const provider = useStore((s) => s.status?.provider)
  const [range, setRange] = useState<(typeof RANGES)[number]>(14)
  const [now, setNow] = useState(() => Date.now())
  const [metricChoice, setMetric] = useState<Metric>()
  const [selected, setSelected] = useState<string>()
  const [tableOpen, setTableOpen] = useState(false)

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])

  // Fresh limits on open (free for Copilot; no-op for Claude).
  const setUsage = useStore((s) => s.setUsage)
  useEffect(() => {
    void window.brain
      .refreshUsage()
      .then(setUsage)
      .catch(() => undefined)
  }, [setUsage])

  const view = useMemo(() => {
    const days = usage?.days ?? []
    const byDate = new Map(days.map((d) => [d.date, d]))
    const dates = lastDates(range)
    const inRange = dates.flatMap((date) => byDate.get(date) ?? [])
    const series = buildSeries(agents, inRange)
    const own = new Set(series.map((s) => s.id))
    const premium = inRange.reduce((sum, d) => sum + dayPremium(d), 0)
    // Copilot users care about premium requests first; switch only if there is something to show.
    const metric: Metric = premium > 0 ? (metricChoice ?? (provider === 'copilot' ? 'premium' : 'tokens')) : 'tokens'
    const valueFor = (day: UsageDay | undefined, s: Series): number =>
      metric === 'premium' ? premiumFor(day, s, own) : fresh(countFor(day, s, own))
    const columns: Column[] = dates.map((date) => {
      const day = byDate.get(date)
      const values = series.map((s) => valueFor(day, s))
      return { date, day, values, total: values.reduce((a, b) => a + b, 0) }
    })
    // The table: the picked day, or the whole range.
    const picked = selected && dates.includes(selected) ? selected : undefined
    const tableDays = picked ? inRange.filter((d) => d.date === picked) : inRange
    const rows = series.map((s) => ({
      series: s,
      tokens: tableDays.reduce((sum, day) => add(sum, countFor(day, s, own)), EMPTY),
      premium: tableDays.reduce((sum, day) => sum + premiumFor(day, s, own), 0)
    }))
    const used = series.filter((_, k) => fresh(rows[k].tokens) > 0 || rows[k].tokens.cacheRead > 0 || rows[k].premium > 0)
    const pickedColumn = picked ? columns.find((c) => c.date === picked) : undefined
    const rangeRows = series.map((s) => ({
      tokens: inRange.reduce((sum, day) => add(sum, countFor(day, s, own)), EMPTY),
      premium: inRange.reduce((sum, day) => sum + premiumFor(day, s, own), 0)
    }))
    const legend = series.filter((_, k) => fresh(rangeRows[k].tokens) > 0 || rangeRows[k].tokens.cacheRead > 0 || rangeRows[k].premium > 0)
    return {
      metric,
      series,
      columns,
      picked,
      rows: rows.filter((r) => used.includes(r.series)),
      tableTotal: rows.reduce(
        (sum, r) => ({ tokens: add(sum.tokens, r.tokens), premium: sum.premium + r.premium }),
        { tokens: EMPTY, premium: 0 }
      ),
      legend: legend.length ? legend : series.slice(0, 1),
      focus: (pickedColumn ?? columns[columns.length - 1]).total,
      total: columns.reduce((sum, c) => sum + c.total, 0),
      runs: (picked ? tableDays : inRange).reduce((sum, d) => sum + d.runs, 0),
      cost: inRange.reduce((sum, d) => sum + d.costUsd, 0),
      premium,
      tablePremium: tableDays.some((d) => dayPremium(d) > 0)
    }
  }, [usage, agents, range, metricChoice, provider, selected])
  const format = view.metric === 'premium' ? formatPremium : compact
  const select = (date: string | undefined): void => {
    setSelected(date)
    if (date) setTableOpen(true)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide" role="dialog" aria-labelledby="usage-title" onClick={(e) => e.stopPropagation()}>
        <header className="usage-head">
          <h2 id="usage-title">Uso</h2>
          <button type="button" className="btn-ghost" onClick={onClose}>
            Cerrar
          </button>
        </header>

        <section>
          <h3 className="usage-h3">Límites de tu plan{usage?.plan ? ` (${usage.plan})` : ''}</h3>
          {usage ? <Limits usage={usage} now={now} /> : <p className="modal-note">Cargando…</p>}
        </section>

        <section>
          {usage?.premiumAudit?.length ? <PremiumAuditTable audit={usage.premiumAudit} /> : null}
          <h3 className="usage-h3">Tareas</h3>
          <TasksSection />
        </section>

        <section className="settings-section">
          <div className="usage-row">
            <h3 className="usage-h3">{view.metric === 'premium' ? 'Premium requests por agente' : 'Tokens por agente'}</h3>
            {view.premium > 0 && (
              <div className="usage-ranges" role="group" aria-label="Qué medir">
                {(['premium', 'tokens'] as const).map((m) => (
                  <button
                    type="button"
                    key={m}
                    className={`btn-ghost${view.metric === m ? ' usage-range-on' : ''}`}
                    aria-pressed={view.metric === m}
                    onClick={() => setMetric(m)}
                  >
                    {m === 'premium' ? 'Premium' : 'Tokens'}
                  </button>
                ))}
              </div>
            )}
            <div className="usage-ranges" role="group" aria-label="Periodo">
              {RANGES.map((r) => (
                <button
                  type="button"
                  key={r}
                  className={`btn-ghost${r === range ? ' usage-range-on' : ''}`}
                  aria-pressed={r === range}
                  onClick={() => setRange(r)}
                >
                  {r} días
                </button>
              ))}
            </div>
          </div>

          <dl className="usage-tiles">
            <div>
              <dt>{view.picked ? longDate(view.picked) : 'Hoy'}</dt>
              <dd>{format(view.focus)}</dd>
            </div>
            <div>
              <dt>{range} días</dt>
              <dd>{format(view.total)}</dd>
            </div>
            <div>
              <dt>{view.picked ? 'Encargos ese día' : 'Encargos'}</dt>
              <dd>{view.runs}</dd>
            </div>
            {view.metric === 'tokens' && (view.premium > 0 || view.cost === 0) ? (
              <div>
                <dt>Premium requests</dt>
                <dd>{formatPremium(view.premium)}</dd>
              </div>
            ) : null}
            {view.cost > 0 || view.premium === 0 ? (
              <div>
                <dt>Coste estimado</dt>
                <dd>{view.cost.toLocaleString('es', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })}</dd>
              </div>
            ) : null}
          </dl>

          <ul className="usage-legend">
            {view.legend.map((s) => (
              <li key={s.id}>
                <i style={{ background: s.color }} />
                {s.name}
              </li>
            ))}
          </ul>
          <Chart columns={view.columns} series={view.series} metric={view.metric} selected={view.picked} onSelect={select} />
          <p className="modal-note">
            {view.metric === 'premium'
              ? 'Premium requests de cada día: el total sale de lo que bajó tu cuota de Copilot en cada encargo; el reparto por agente es una estimación según el multiplicador del modelo que usó cada uno.'
              : 'Tokens nuevos de cada día (entrada, salida y caché escrita), sin contar lecturas de caché. El coste (Claude) es una estimación a precio de lista; con suscripción no se cobra aparte. Las premium requests (Copilot) son las que descuenta tu plan.'}{' '}
            Haz clic en un día para ver su desglose.
          </p>

          <details
            className="usage-table"
            open={tableOpen}
            onToggle={(e) => setTableOpen((e.currentTarget as HTMLDetailsElement).open)}
          >
            <summary>
              {view.picked ? `Desglose del ${longDate(view.picked)}` : `Desglose de los últimos ${range} días`}
            </summary>
            {view.picked && (
              <button type="button" className="link-button usage-table-all" onClick={() => setSelected(undefined)}>
                Ver todo el periodo
              </button>
            )}
            {view.rows.length === 0 ? (
              <p className="modal-note">Sin actividad.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Agente</th>
                    {view.tablePremium && <th title="Estimado por agente">Premium</th>}
                    <th>Entrada</th>
                    <th>Salida</th>
                    <th>Caché escrita</th>
                    <th>Caché leída</th>
                  </tr>
                </thead>
                <tbody>
                  {view.rows.map((r) => (
                    <tr key={r.series.id}>
                      <th>
                        <i style={{ background: r.series.color }} />
                        {r.series.name}
                      </th>
                      {view.tablePremium && <td>{formatPremium(r.premium)}</td>}
                      <td>{compact(r.tokens.input)}</td>
                      <td>{compact(r.tokens.output)}</td>
                      <td>{compact(r.tokens.cacheWrite)}</td>
                      <td>{compact(r.tokens.cacheRead)}</td>
                    </tr>
                  ))}
                </tbody>
                {view.rows.length > 1 && (
                  <tfoot>
                    <tr>
                      <th>Total</th>
                      {view.tablePremium && <td>{formatPremium(view.tableTotal.premium)}</td>}
                      <td>{compact(view.tableTotal.tokens.input)}</td>
                      <td>{compact(view.tableTotal.tokens.output)}</td>
                      <td>{compact(view.tableTotal.tokens.cacheWrite)}</td>
                      <td>{compact(view.tableTotal.tokens.cacheRead)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            )}
          </details>
        </section>
      </div>
    </div>
  )
}

/** Header button with a tiny meter of the fullest plan limit. */
export function UsageButton({ onClick }: { onClick: () => void }) {
  const usage = useStore((s) => s.usage)
  const now = Date.now()
  // Same rule as the meters: counted limits (premium) show their count, time windows expire.
  const percentOf = (l: UsageLimit): number => {
    const counts = countsOf(l)
    return Math.min(100, counts ? (counts.used / counts.total) * 100 : l.percent)
  }
  const live = (usage?.limits ?? []).filter((l) => countsOf(l) || l.resetsAt === undefined || l.resetsAt > now)
  const top = live.length ? Math.round(Math.max(...live.map(percentOf))) : undefined
  const level = top === undefined ? 'ok' : top >= 95 ? 'critical' : top >= 80 ? 'warn' : 'ok'
  return (
    <button
      type="button"
      className="btn-ghost usage-button"
      onClick={onClick}
      title={top === undefined ? 'Ver uso' : `Límite más lleno: ${top} %`}
    >
      Uso
      {top !== undefined && (
        <span className="usage-mini" aria-hidden="true">
          <span className={`meter-fill meter-${level}`} style={{ width: `${top}%` }} />
        </span>
      )}
    </button>
  )
}
