import { type FormEvent, useRef, useState } from 'react'
import { api, ApiError, useLive, type What } from './live'
import { LostBar, State, UnitPicker } from './parts'
import { isCooling, limitValue, savedLimits, unitName, WHATS } from './words'

const ROWS: Record<What, [heading: string, name: string]> = {
  temp: ['Temperature above, °C', 'Temperature'], power: ['Power draw above, kW', 'Power'], fan: ['Fan speed below, rpm', 'Fan'],
}
const LEVELS = ['warning', 'critical'] as const
const ALL = Array.from({ length: 24 }, (_, i) => i)
/** One reading's limit field, named as the server names it: "temp0" is the temperature warning. */
type Field = `${What}${0 | 1}`
type Pair = [number, number]

export function Limits() {
  const { floor } = useLive()
  const [picked, setPicked] = useState<number[]>([])
  // Only what a person typed is sent. Every other limit stays as it is, even if someone else has just changed it.
  const [typed, setTyped] = useState<Partial<Record<Field, string>>>({})
  const [wrong, setWrong] = useState<Partial<Record<Field, string>>>({})
  const [failed, setFailed] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<{ units: number[]; limits: [Pair, Pair, Pair][] } | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const n = picked.length

  /** The value the selected units share, or null when they differ. */
  const shared = (k: number, level: 0 | 1) => {
    const values = new Set(picked.map((i) => floor.units[i]?.limits[k]?.[level]))
    return values.size === 1 ? [...values][0] ?? null : null
  }
  const varies = n > 0 && WHATS.some((_, k) => shared(k, 0) === null || shared(k, 1) === null)
  function pick(units: number[]) {
    // What was typed stays while units are added or removed, but never moves to a different selection.
    if (!units.some((i) => picked.includes(i))) setTyped({})
    setPicked(units); setWrong({}); setFailed('')
  }

  function refuse(fields: Partial<Record<Field, string>>, text: string) {
    setWrong(fields); setFailed(text)
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid]')?.focus())
  }
  async function send(path: string, body: object) {
    setBusy(true); setWrong({}); setFailed('')
    try {
      const limits = await api<[Pair, Pair, Pair][]>('POST', path, { units: picked, ...body })
      setSaved({ units: picked, limits }); setTyped({})
    } catch (e) {
      if (e instanceof ApiError) refuse(e.fields, Object.keys(e.fields).length ? 'Nothing has been saved.' : e.message)
    }
    setBusy(false)
  }
  function save(e: FormEvent) {
    e.preventDefault()
    const bad: Partial<Record<Field, string>> = {}
    const limits = WHATS.map((what, k) => ([0, 1] as const).map((level) => {
      const text = typed[`${what}${level}`]?.trim()
      if (text === undefined || (text === '' && shared(k, level) === null)) return null
      const value = limitValue(text)
      if (value === null) bad[`${what}${level}`] = /,\d{3}$/.test(text) ? 'Leave out the comma for thousands.' : 'Enter a number of 0 or more.'
      return value
    }))
    if (Object.keys(bad).length) return refuse(bad, 'Nothing has been saved.')
    void send('/limits', { limits })
  }

  if (saved) {
    return <><LostBar /><div className="head"><h1>Limits</h1></div>
      <p role="status"><State is="normal">Limits saved for {saved.units.length > 4 ? `${saved.units.length} units` : saved.units.map(unitName).join(', ')}</State></p>
      <p>{savedLimits(saved.limits)}</p>
      <button className="btn ghost" autoFocus onClick={() => setSaved(null)}>Edit more limits</button></>
  }
  return <>
    <LostBar />
    <div className="head"><div><h1>Limits</h1><p className="muted">A change applies to the next reading. Past alerts do not change.</p></div></div>
    <div><div className="field" role="group" aria-label="Units"><span>Units <span className="muted" style={{ display: 'inline' }}>· {n ? `${n} selected` : 'none selected'}</span></span>
      <UnitPicker picked={picked} onPick={pick} />
      <p className="quick"><button type="button" className="link" onClick={() => pick(ALL.filter((i) => !isCooling(i)))}>All racks</button>
        <button type="button" className="link" onClick={() => pick(ALL.filter(isCooling))}>All cooling units</button>
        <button type="button" className="link" onClick={() => pick([])}>Clear</button></p></div>
      <form className="side" ref={form} onSubmit={save} noValidate autoComplete="off"><table><thead><tr><th>Reading</th><th>Warning</th><th>Critical</th></tr></thead>
        <tbody>{WHATS.map((what, k) => <tr key={what}><td>{ROWS[what][0]}</td>{([0, 1] as const).map((level) => {
          const field: Field = `${what}${level}`, now = n ? shared(k, level) : null, text = wrong[field]
          return <td key={level}><input inputMode="decimal" maxLength={9} aria-label={`${ROWS[what][1]} ${LEVELS[level]}`} disabled={!n}
            placeholder={n && now === null ? 'Varies' : ''} value={(n ? typed[field] : undefined) ?? now ?? ''}
            aria-invalid={text ? true : undefined} aria-describedby={text ? `err-${field}` : undefined}
            onChange={(e) => setTyped({ ...typed, [field]: e.target.value })} />
            {text && <p className="err" id={`err-${field}`}>{text}</p>}</td>
        })}</tr>)}</tbody></table>
        {varies && <p className="muted" style={{ marginTop: 14 }}>“Varies” means the selected units have different limits. Leave it empty to keep each one as it is.</p>}
        <p style={{ marginTop: 18 }}><button className="btn" disabled={!n || busy}>{n > 1 ? `Save for ${n} units` : 'Save limits'}</button> <span className="err" role="alert">{failed}</span></p>
        {picked.some((i) => floor.units[i]?.own_limits) && <button type="button" className="link" disabled={busy} onClick={() => void send('/limits/original', {})}>Go back to the original limits</button>}
      </form></div>
  </>
}
