import { type CSSProperties, type ReactNode, useRef, useState } from 'react'
import { AiSummary, AiWhy } from './Ai'
import { FloorPlan, type FloorView } from './Floor'
import { type Alert, api, ApiError, type Fault, go, type Simulation, useClosed, useLive } from './live'
import { Chart, Link, LostBar, Mark, Reading, ReadingsTable, Severity, State, statusOf, UnitPicker, useAcknowledge, useHistory, WORD } from './parts'
import {
  ago, calm, clock, counts, crossed, day, expectation, FAULT, faultNames, LABEL, limitText, openWords, place, severityWord, show,
  simulatedTime, title, unitName, WHATS, when,
} from './words'
import { ProcedureButton } from './Procedure'

const PAGES = [['overview', '/', 'Floor'], ['alerts', '/alerts', 'Alerts'], ['limits', '/limits', 'Limits'], ['simulator', '/simulator', 'Simulator'], ['site', '/site', 'Site summary']] as const

export function TopBar({ page, name, signOut, children }: { page: (typeof PAGES)[number][0]; name: string; signOut: () => void; children: ReactNode }) {
  return <div className="top"><strong><Mark size={31} box="var(--accent)" line="var(--accent-ink)" />Setpoint</strong>
    <nav aria-label="Main">{PAGES.map(([id, to, label]) => <Link key={id} to={to} aria-current={page === id ? 'page' : undefined}>{label}</Link>)}</nav>
    {children}
    <span className="who"><b title={name}>{name}</b><button className="link" onClick={signOut}>Sign out</button></span>
  </div>
}

export function Frame({ page, screen, stale, children, signOut }: {
  page: (typeof PAGES)[number][0]; screen: string; stale?: boolean; children: ReactNode; signOut: () => void
}) {
  const { me, floor, lost, quietFor } = useLive()
  return <div className="device">
    <TopBar page={page} name={me.name} signOut={signOut}>
      <span className={lost ? 'live lost' : 'live'}>{lost ? 'Not live, last reading ' : 'Live, last reading '}{ago(quietFor)}</span></TopBar>
    {floor.simulation && screen !== 'simulator-running' && screen !== 'simulator' && <SimulationBar sim={floor.simulation} desktop />}
    <section data-screen={screen} data-nav={page} className={stale ? 'on stale' : 'on'}>{children}</section>
  </div>
}

export function SimulationBar({ sim, desktop }: { sim: Simulation; desktop?: boolean }) {
  const { me } = useLive()
  return <div className="simbar"><span><b>Simulated incident</b> · {clock(simulatedTime(sim), me.timezone, true)}{sim.paused && ' · Paused'} · {faultNames(sim)}</span>
    {desktop && <><Link className="link" to="/simulator/running">Open simulator</Link><EndButton>End it</EndButton></>}</div>
}

function EndButton({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  const [failed, setFailed] = useState(false)
  return <><button className="link" style={style} onClick={() => void api('DELETE', '/simulation').then(() => setFailed(false), () => setFailed(true))}>{children}</button>
    {failed && <b role="alert"> Not ended. Try again.</b>}</>
}

export function Overview() {
  const { floor, lost, receivedAt, me, reconnect } = useLive()
  const at = clock(receivedAt, me.timezone, true)
  const quiet = floor.units.filter((u) => u.status === 'none')
  return <>
    <LostBar />
    <div className="floor-title"><h1>Live floor</h1>{!lost && counts(floor.units).map((c) => <State key={c.status} is={c.status}>{c.n} {c.status === 'none' ? 'no data' : c.status}</State>)}</div>
    <div className="split"><FloorPlan units={floor.units} stale={lost} simulation={floor.simulation} start={floor.alerts[0]?.unit ?? 0} />
      <aside>{lost ? <><h2>{openWords(floor.alerts.length)} at {at}</h2>
        <ul className="list">{floor.alerts.map((a) => <li className="item" key={a.id}>{title(a)}</li>)}</ul>
        <p style={{ marginTop: 16 }}><button className="btn ghost" onClick={reconnect}>Reconnect now</button></p></>
        : <><h2>{openWords(floor.alerts.length)}</h2>
          {floor.alerts.length ? <ul className="list">{floor.alerts.map((a) => <li key={a.id}><Link className="item" to={`/units/${a.unit}`}><Severity alert={a} />
            <b>{title(a)}</b><span className="muted"><Reading alert={a} /> {a.ack ? `${a.ack.by} has it.` : 'Not acknowledged.'}</span></Link></li>)}</ul>
            : <><p className="muted">{calm(floor)} New alerts appear here.</p><LastClosed /></>}
          {quiet.length > 0 && <div style={{ marginTop: 22 }}><h2>No data</h2>{quiet.map((u) => <p key={u.name}>{u.name}: last reading at {clock(u.last_seen, me.timezone, true)}. Its condition is unknown.</p>)}</div>}</>}
      </aside></div>
  </>
}

function LastClosed() {
  const last = useClosed()?.[0], { me, now } = useLive()
  if (!last?.closed_at) return null
  return <><p className="muted">Last alert: {unitName(last.unit)} {LABEL[last.what].toLowerCase()}, closed {when(last.closed_at, me.timezone, now)}.</p>
    <Link className="link" to="/alerts">See past alerts</Link></>
}

export function UnitPage({ unit }: { unit: number }) {
  const { floor, me, lost } = useLive()
  const points = useHistory(unit)
  const u = floor.units[unit], mine = floor.alerts.filter((a) => a.unit === unit)
  if (!u) return null
  const first = mine[0]?.what
  const order = first ? [first, ...WHATS.filter((w) => w !== first)] : WHATS
  const status = lost ? 'none' : u.status
  return <>
    <LostBar />
    <div className="head"><div><Link className="link" to="/">Back to floor</Link><h1>{u.name}</h1><p className="muted">{place(unit, true)}</p></div>
      <State is={status}>{lost ? 'Old reading' : WORD[u.status]}{!lost && mine.length > 0 && u.status !== 'none' && mine.every((a) => a.ack) && ', acknowledged'}</State></div>
    <div className="split"><div data-charts="live">{order.map((w, i) => <Chart key={w} unit={unit} what={w} points={points} size={i ? 'half' : 'main'} />)}<ReadingsTable points={points} /></div>
      <aside>
        {u.status === 'none' && <div className="alert-part"><h2>No data</h2><p>Last reading at {clock(u.last_seen, me.timezone, true)}. The current condition of this unit is unknown.</p></div>}
        {mine.map((a) => <AlertPart key={a.id} alert={a} silent={u.status === 'none'} />)}
        {u.readings && !mine.length && <><h2>No open alerts</h2><p>Every reading on this unit is within its limits.</p>
          <p className="muted">Temperature {show('temp', u.readings[0])}, power draw {show('power', u.readings[1])}, fan speed {show('fan', u.readings[2])}.</p></>}
      </aside></div>
  </>
}

function AlertPart({ alert: a, silent }: { alert: Alert; silent: boolean }) {
  const { me } = useLive()
  const { state, send } = useAcknowledge(a)
  return <div className="alert-part"><h2>{{ temp: 'Too hot', power: 'Too much power', fan: 'Fan slow' }[a.what]} since {clock(a.opened_at, me.timezone)}</h2>
    <p>{silent && 'Last reading: '}{show(a.what, a.value)}. The {severityWord(a).toLowerCase()} limit is {limitText(a)}.</p>
    {a.ack ? <><p><b>{a.ack.by} acknowledged this at {clock(a.ack.at, me.timezone)}.</b></p><p>The alert stays open until the reading is back within its limit.</p></>
      : <><button className="btn" disabled={state === 'sending'} onClick={() => void send()}>{state === 'failed' ? 'Try again' : 'Acknowledge'}</button>
        {state === 'failed' && <p className="err" role="alert">Not sent. Others cannot see that you have this.</p>}</>}
    <AiSummary alert={a} /><ProcedureButton alert={a} /></div>
}

export function Alerts() {
  const { floor, me, now } = useLive()
  const closed = useClosed()
  const stamp = (at: string) => `${day(at, me.timezone, now)} ${clock(at, me.timezone)}`
  const row = (a: Alert) => <tr key={a.id} className="go" onClick={() => go(`/units/${a.unit}`)}>
    <td><State is={statusOf(a)}>{a.closed_at ? 'Closed' : severityWord(a)}</State></td>
    <td><Link to={`/units/${a.unit}`} onClickCapture={(e) => e.stopPropagation()}>{unitName(a.unit)}</Link></td><td>{crossed(a)}</td>
    <td>{stamp(a.opened_at)}</td><td>{a.closed_at ? stamp(a.closed_at) : 'Open'}</td>
    <td>{a.ack ? `${a.ack.by}, ${clock(a.ack.at, me.timezone)}` : a.closed_at ? 'Nobody' : 'Nobody yet'}</td></tr>
  return <><LostBar /><div className="head"><h1>Alerts</h1></div>
    <table><thead><tr><th>State</th><th>Unit</th><th>What happened</th><th>Opened</th><th>Closed</th><th>Acknowledged by</th></tr></thead>
      <tbody className="num">{floor.alerts.map(row)}{closed?.map(row)}
        {!closed && <tr><td colSpan={6} role="status">Loading closed alerts.</td></tr>}
        {closed && !closed.length && !floor.alerts.length && <tr><td colSpan={6}>No alerts yet. {calm(floor)}</td></tr>}</tbody></table></>
}

const FAULTS: [Fault, string, string][] = [
  ['fan', 'Fan slows down', 'Speed falls to half over 2 minutes'],
  ['heat', 'Overheating', 'Temperature climbs 1 °C every 10 seconds'],
  ['power', 'Power spike', 'Power draw jumps by 40%'],
  ['silent', 'Stops reporting', 'The unit sends nothing and shows as No data'],
]

export function SimulatorSetup() {
  const { floor } = useLive()
  const sim = floor.simulation, open = sim !== null && !sim.over
  const [chosen, setChosen] = useState<number[]>([11])
  const [fault, setFault] = useState<Fault>('fan')
  const [error, setError] = useState('')
  const busy = open ? sim.faults.filter((f) => f.on).map((f) => f.unit) : []
  const picked = chosen.filter((i) => !busy.includes(i)), n = picked.length

  async function start() {
    try {
      await api('POST', '/simulation/faults', { units: picked, fault })
      go('/simulator/running')
    } catch (e) { setError(e instanceof ApiError ? e.message : 'The fault did not start. Try again.') }
  }
  return <>
    <div className="head"><div><h1>Simulator</h1><p className="muted">All equipment here is simulated. A fault changes the readings a unit sends, so alerts fire exactly as they would for real.</p></div></div>
    {open && <div className="bar"><b>Incident open: {faultNames(sim)}</b>Faults you start now are added to it.<br />
      <Link className="link" to="/simulator/running" style={{ color: 'inherit' }}>Return to it</Link>{' '}
      <EndButton style={{ color: 'inherit', marginLeft: 16 }}>End it and start fresh</EndButton></div>}
    <div><div className="field" role="group" aria-label="Units"><span>Units <span className="muted" style={{ display: 'inline' }}>· {n ? `${n} selected` : 'none selected'}</span></span>
      <UnitPicker picked={picked} busy={busy} onPick={setChosen} /></div>
      <div className="side"><div role="radiogroup" aria-label="Fault">{FAULTS.map(([id, name, what]) => <label className="pick" key={id}>
        <input type="radio" name="fault" checked={fault === id} onChange={() => setFault(id)} />{name}<span className="muted">{what}</span></label>)}</div>
        <p style={{ margin: '18px 0 0' }} aria-live="polite"><b>What to expect:</b> {expectation(picked, fault, floor.units, open)}</p>
        <p style={{ marginTop: 20 }}><button className="btn" disabled={!n} onClick={() => void start()}>{open ? 'Add' : 'Start'} {n > 1 ? `${n} faults` : 'fault'}</button></p>
        {error && <p className="err" role="alert">{error}</p>}</div></div>
  </>
}

export function SimulatorRunning() {
  const { floor, me, lost } = useLive()
  const sim = floor.simulation, view = useRef<FloorView>(null)
  const [failed, setFailed] = useState(false)
  const call = (...request: Parameters<typeof api>) => void api(...request).then(() => setFailed(false), () => setFailed(true))
  if (!sim) {
    return <><div className="head"><h1>No simulated fault is running</h1></div><p>Every unit sends its usual readings.</p><Link className="btn" to="/simulator">Start a fault</Link></>
  }
  const all = sim.faults, on = all.filter((f) => f.on)
  const name = (f: (typeof all)[number]) => `${unitName(f.unit)}: ${FAULT[f.fault]}`
  const heading = all.length === 1 && all[0] ? name(all[0]) : on.length ? `${on.length} fault${on.length === 1 ? '' : 's'} running` : `${all.length} faults, all stopped`
  const play = (to: Partial<Simulation>) => call('POST', '/simulation', { speed: sim.speed, paused: sim.paused, ...to })
  return <>
    <LostBar />
    <div className="head"><div><h1>{heading}</h1><p className="muted">Simulated. {on.length
      ? `Started by ${sim.started_by} at ${clock(sim.started_at, me.timezone)}. ${all.length === 1 ? 'It runs until you stop it.' : 'Faults run until you stop them.'}`
      : sim.over ? 'Stopped. Nothing is over a limit.' : 'Stopped. Alerts close as readings come back within limits.'}</p></div>
      <div className="play"><div className="speeds" role="group" aria-label="Playback speed">{[1, 10, 30].map((s) =>
        <button key={s} aria-label={s === 1 ? 'Real time' : `${s} times faster`} aria-pressed={sim.speed === s} onClick={() => play({ speed: s })}>{s}×</button>)}</div>
        <Link className="btn ghost" to="/simulator">Add fault</Link>
        <button className="btn ghost" disabled={sim.over} onClick={() => play({ paused: !sim.paused })}>{sim.paused ? 'Resume' : 'Pause'}</button>
        {on.length ? <button className="btn" onClick={() => call('DELETE', '/simulation/faults')}>{all.length > 1 ? 'Stop all' : 'Stop fault'}</button>
          : <button className="btn" onClick={() => void api('DELETE', '/simulation').then(() => go('/simulator'), () => setFailed(true))}>End simulation</button>}</div></div>
    {failed && <p className="err" role="alert">That did not reach the server. Try again.</p>}
    <div className="split"><FloorPlan ref={view} units={floor.units} stale={lost} simulation={sim} start={(on[0] ?? all[0])?.unit ?? 0} />
      <aside className="sim-side"><p className="sim-clock">{clock(simulatedTime(sim), me.timezone, true)}</p><p className="muted">Simulated time{sim.paused && ', paused'}</p>
        {all.length > 1 && <><h2>Faults</h2><ul className="list">{all.map((f) => <li className="fault" key={f.unit}><span>{name(f)}<br /><span className="muted">{f.on ? `Since ${clock(f.since, me.timezone, true)}` : 'Stopped'}</span></span>
          {f.on && <button className="btn ghost" aria-label={`Stop ${name(f)}`} onClick={() => call('DELETE', `/simulation/faults?unit=${f.unit}`)}>Stop</button>}</li>)}</ul></>}
        <h2>{openWords(floor.alerts.length)}</h2><ul className="list">{floor.alerts.map((a) => <SideAlert key={a.id} alert={a} onGo={() => view.current?.go(a.unit) || go(`/units/${a.unit}`)} />)}</ul>
        <h2>What happened</h2><ol className="sim-log" role="log" tabIndex={0} aria-label="What happened, newest first">{sim.log.map((l, i) =>
          <li key={sim.log.length - i}><time>{clock(l.at, me.timezone, true)}</time><span>{l.text}</span></li>)}</ol></aside></div>
  </>
}

function SideAlert({ alert: a, onGo }: { alert: Alert; onGo: () => void }) {
  const { me } = useLive()
  const { state, send } = useAcknowledge(a)
  return <li className="item"><Severity alert={a} /><b>{title(a)}</b><span className="muted"><Reading alert={a} /></span><AiWhy alert={a} /><br />
    <button className="btn ghost" aria-label={`Go to ${unitName(a.unit)}`} onClick={onGo}>Go to unit</button>
    {a.ack ? <span className="muted" style={{ display: 'block', marginTop: 8 }}>Acknowledged by {a.ack.by} at {clock(a.ack.at, me.timezone)}. Open until readings recover.</span>
      : <button className="btn" aria-label={`Acknowledge: ${title(a)}`} disabled={state === 'sending'} onClick={() => void send()}>{state === 'failed' ? 'Not sent. Try again' : 'Acknowledge'}</button>}</li>
}
