import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { type Alert, api, ApiError, go, type Status, useLive, type What } from './live'
import { age, ago, clock, LABEL, laneOf, LANES, limitText, place, severityWord, show, SIGN, unitName } from './words'

export function Link({ to, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...rest} href={to} onClick={(e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return
    e.preventDefault()
    go(to)
  }} />
}

const FACE: Record<Status, ReactNode> = {
  critical: <><path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z" fill="#dc3c3d" /><path d="M8 4v5M8 11v1.4" stroke="#fff" strokeWidth="2" /></>,
  warning: <><path d="M8 1l7.5 14H.5z" fill="#fbb315" /><path d="M8 6v4M8 11.6V13" stroke="#111" strokeWidth="1.8" /></>,
  normal: <><circle cx="8" cy="8" r="7" fill="none" stroke="#0aac23" strokeWidth="2" /><path d="M5 8l2.2 2.2L11 6" fill="none" stroke="#0aac23" strokeWidth="2" /></>,
  none: <circle cx="8" cy="8" r="6.5" fill="none" stroke="#7d8a90" strokeWidth="2" strokeDasharray="3 2.5" />,
}
/** A status is always an icon and words, never colour alone. */
export function State({ is, children }: { is: Status; children: ReactNode }) {
  return <span className={`st ${is}`}><svg viewBox="0 0 16 16" aria-hidden="true">{FACE[is]}</svg>{children}</span>
}
export const statusOf = (a: Alert): Status => (a.closed_at ? 'normal' : a.severity === 2 ? 'critical' : 'warning')
export const WORD: Record<Status, string> = { critical: 'Critical', warning: 'Warning', normal: 'Normal', none: 'No data' }

export function useAge(a: Alert) {
  const { floor, now, receivedAt } = useLive()
  return age(Date.parse(floor.at) + (now - receivedAt) - Date.parse(a.opened_at))
}
export function Severity({ alert }: { alert: Alert }) {
  return <State is={statusOf(alert)}>{severityWord(alert)}, {useAge(alert)}</State>
}

/** A silent unit's value is its last one, and says so. */
export function Reading({ alert: a }: { alert: Alert }) {
  const silent = useLive().floor.units[a.unit]?.status === 'none'
  return <>{silent && 'No data now. Last reading: '}{show(a.what, a.value)}, limit {limitText(a)}.</>
}

/** Says so when the feed is lost. */
export function LostBar() {
  const { lost, quietFor, receivedAt, me } = useLive()
  if (!lost) return null
  return <div className="bar" role="status"><b>Live feed lost {ago(quietFor)}. Reconnecting.</b>These are the readings from {clock(receivedAt, me.timezone, true)}. Alerts raised since then are not shown.</div>
}

export function Mark({ size, box = '#a4e6df', line = '#02393a' }: { size: number; box?: string; line?: string }) {
  return <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill={box} />
    <path d="M4 17h6l4-10 5 18 4-10h5" fill="none" stroke={line} strokeWidth="2.6" strokeLinejoin="round" /></svg>
}

/** Where the unit stands in its row. */
export function Row({ unit }: { unit: number }) {
  const lane = laneOf(unit)
  return <div className="mini" role="img" aria-label={place(unit, true)}>
    {[`${lane}1`, '1', '2', '3', '4', `${lane}2`].map((name, i) => <span key={name} className={i === unit % 6 ? 'here' : ''}>{name}</span>)}
  </div>
}

/** Every unit as a button, lane by lane. A busy unit cannot be picked. */
export function UnitPicker({ picked, busy = [], onPick }: { picked: number[]; busy?: number[]; onPick: (units: number[]) => void }) {
  return <div className="choose">{LANES.map((lane, l) => [<b key={lane}>Lane {lane}</b>, ...Array.from({ length: 6 }, (_, k) => {
    const i = l * 6 + k, on = busy.includes(i)
    return <button key={i} type="button" disabled={on} aria-pressed={picked.includes(i)} aria-label={unitName(i) + (on ? ', has a fault' : '')}
      onClick={() => onPick(picked.includes(i) ? picked.filter((p) => p !== i) : [...picked, i].sort((a, b) => a - b))}>
      {unitName(i).replace('Rack ', '')}{on && <small>Has a fault</small>}</button>
  })])}</div>
}

/** Acknowledging counts only when the server has confirmed it. A failure is shown, never queued. */
export function useAcknowledge(alert: Alert | undefined) {
  const [state, setState] = useState<'idle' | 'sending' | 'failed'>('idle')
  const id = alert?.id
  useEffect(() => setState('idle'), [id])
  return {
    state,
    send: async () => {
      setState('sending')
      try {
        await api('POST', `/alerts/${id}/acknowledge`)
        setState('idle')
      } catch (e) {
        // 409: it has just closed, and the live feed is about to say so.
        setState(e instanceof ApiError && e.status === 409 ? 'idle' : 'failed')
      }
    },
  }
}

type Point = { at: number; v: [number, number, number] }
export function useHistory(unit: number): Point[] {
  const { floor, receivedAt } = useLive()
  const [stored, setStored] = useState<Point[]>([])
  useEffect(() => {
    let current = true
    const read = () => api<[string, Point['v']][]>('GET', `/units/${unit}/history`).then(
      (rows) => { if (current) setStored(rows.map(([at, v]) => ({ at: Date.parse(at), v }))) }, () => {})
    setStored([])
    read()
    const timer = setInterval(read, 10000)
    return () => { current = false; clearInterval(timer) }
  }, [unit])
  const now = floor.units[unit]
  void receivedAt
  return now?.readings ? [...stored, { at: Date.parse(now.last_seen), v: now.readings }] : stored
}

const SPAN = 30 * 60000
export function Chart({ unit, what, points, size }: { unit: number; what: What; points: Point[]; size: 'main' | 'half' | 'small' }) {
  const { floor, me } = useLive()
  const [hover, setHover] = useState<Point | null>(null)
  const svg = useRef<SVGSVGElement>(null)
  const k = { temp: 0, power: 1, fan: 2 }[what] as 0 | 1 | 2
  const now = floor.units[unit]
  if (!now) return null
  const [warning, critical] = now.limits[k]
  const end = Date.parse(floor.at), start = end - SPAN
  const seen = points.filter((p) => p.at >= start)
  const values = [...seen.map((p) => p.v[k]), warning, critical]
  const step = { temp: 5, power: 2, fan: 500 }[what]
  const top = Math.ceil((Math.max(...values) + step * 0.3) / step) * step
  const low = Math.max(0, Math.floor((Math.min(...values) - step * 0.3) / step) * step)
  const small = size === 'small'
  const [W, H, L, R, B] = small ? [354, 170, 40, 84, 20] : size === 'main' ? [1200, 230, 44, 104, 30] : [560, 190, 44, 104, 30]
  const x = (at: number) => L + ((at - start) / SPAN) * (W - L - R)
  const y = (v: number) => 8 + ((top - v) / (top - low)) * (H - 8 - B)
  // A gap longer than two missing points is drawn as a gap: nothing was measured there.
  const line = seen.map((p, i) => `${i && p.at - (seen[i - 1]?.at ?? 0) < 25000 ? 'L' : 'M'}${x(p.at).toFixed(1)} ${y(p.v[k]).toFixed(1)}`).join('')
  const current = now.readings ? show(what, now.readings[k]) : 'No data'

  return <div className={`chart ${small ? '' : size}`}>
    <header><h2>{LABEL[what]}</h2><b className="num">{current}</b></header>
    <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${LABEL[what]} over the last 30 minutes, now ${current}`}
      onPointerLeave={() => setHover(null)}
      onPointerMove={(e) => {
        const box = svg.current?.getBoundingClientRect()
        if (!box || !seen.length) return
        const at = start + ((((e.clientX - box.left) / box.width) * W - L) / (W - L - R)) * SPAN
        setHover(seen.reduce((a, b) => (Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a)))
      }}>
      {[low, top].map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--line)" /><text x={L - 6} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
      {([[warning, '--warn', 'Warning'], [critical, '--crit', 'Critical']] as const).map(([v, colour, name]) => <g key={name}>
        <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={`var(${colour})`} strokeDasharray="5 4" /><text x={W - R + 6} y={y(v) + 4}>{name} {v}</text></g>)}
      <path fill="none" stroke="var(--series)" strokeLinejoin="round" d={line} />
      {now.readings && <circle cx={x(end)} cy={y(now.readings[k])} r="4" fill="var(--series)" stroke="var(--surface)" strokeWidth="2" />}
      {[0, 10, 20, 30].map((m) => <text key={m} x={x(start + m * 60000)} y={H - 4} textAnchor="middle">{clock(start + m * 60000, me.timezone)}</text>)}
      {hover && <line x1={x(hover.at)} x2={x(hover.at)} y1="8" y2={H - B} stroke="var(--muted)" />}
    </svg>
    <div className="tip muted num">{hover && `${clock(hover.at, me.timezone, true)}, ${show(what, hover.v[k])}`}</div>
  </div>
}

export function ReadingsTable({ points }: { points: Point[] }) {
  const { floor, me } = useLive()
  const end = Date.parse(floor.at)
  const rows = [30, 25, 20, 15, 10, 5, 0].map((m) => {
    const at = end - m * 60000
    return { at, point: points.findLast((p) => p.at <= at && at - p.at < 60000) }
  })
  return <details><summary>Show readings as a table</summary><table className="num">
    <thead><tr><th>Time</th>{(['temp', 'power', 'fan'] as const).map((w) => <th key={w}>{LABEL[w]}, {SIGN[w]}</th>)}</tr></thead>
    <tbody>{rows.map(({ at, point }) => <tr key={at}><td>{clock(at, me.timezone)}</td>
      {point ? <><td>{point.v[0].toFixed(1)}</td><td>{point.v[1].toFixed(1)}</td><td>{Math.round(point.v[2])}</td></> : <><td>No data</td><td>No data</td><td>No data</td></>}</tr>)}</tbody>
  </table></details>
}
