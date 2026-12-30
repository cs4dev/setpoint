import { type ReactNode, useEffect, useState } from 'react'
import { type Alert, ApiError, go, useAlert, useLive } from './live'
import { AiOnPhone } from './Ai'
import { Chart, Link, Row, Severity, State, statusOf, useAcknowledge, useHistory, WORD } from './parts'
import { hasProcedure } from './Procedure'
import { needsHomeScreen, notificationsOn, supported, turnOn } from './push'
import { SimulationBar } from './Desktop'
import { ago, calm, clock, LANES, limitText, minutes, openWords, place, severityWord, show, title, unitName } from './words'

export function PhoneFrame({ tab, screen, children }: { tab: 'alerts' | 'units'; screen: string; children: ReactNode }) {
  const { floor, lost, receivedAt, now, me } = useLive()
  return <div className="device">
    {floor.simulation && <SimulationBar sim={floor.simulation} />}
    <section data-screen={screen} className="phone on">
      {lost && <div className="bar" role="status"><b>No signal</b>Showing readings from {clock(receivedAt, me.timezone)}, {ago(now - receivedAt)}.</div>}
      {children}</section>
    <nav className="tabs" aria-label="Main"><Link to="/phone" aria-current={tab === 'alerts' ? 'page' : undefined}>Alerts</Link>
      <Link to="/phone/units" aria-current={tab === 'units' ? 'page' : undefined}>Units</Link></nav>
  </div>
}

export function PhoneNotify() {
  const { me } = useLive()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function ask() {
    setBusy(true)
    try {
      if ((await turnOn(me.push_key)) === 'on') return go('/phone', true)
      setError('Notifications are blocked for Setpoint. Allow them in this phone’s settings, then try again.')
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Notifications could not be turned on. Try again.')
    }
    setBusy(false)
  }
  return <div className="device"><section data-screen="phone-notify" className="phone bare form on">
    <h1>Get alerts on this phone</h1><p style={{ margin: '10px 0 20px' }}>Get a notification when a reading falls outside its limits. Tap it to see the unit and where to find it.</p>
    {needsHomeScreen ? <div className="ai" style={{ marginTop: 28 }}><h2>First, add Setpoint to your Home Screen</h2><p>iPhone only allows notifications from apps on the Home Screen.</p>
      <ol><li>Tap Share in Safari.</li><li>Tap Add to Home Screen, then Add.</li><li>Open Setpoint from the new icon and sign in.</li></ol></div>
      : supported ? <button className="btn" disabled={busy} onClick={() => void ask()}>Turn on notifications</button>
        : <p><b>This browser cannot show notifications.</b></p>}
    {error && <p className="err" role="alert">{error}</p>}
    <button className="btn ghost" onClick={() => go('/phone', true)}>Not now</button>
  </section></div>
}

export function PhoneAlerts({ signOut }: { signOut: () => void }) {
  const { floor, me, lost, quietFor } = useLive()
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => { notificationsOn().then(setOn, () => setOn(null)) }, [])
  return <>
    <h1 style={{ marginBottom: 14 }}>{openWords(floor.alerts.length)}</h1>
    {floor.alerts.length ? <ul className="list">{floor.alerts.map((a) => <li key={a.id}><Link className="item" to={`/phone/alerts/${a.id}`}><Severity alert={a} />
      <b>{title(a)}</b><span className="muted">{floor.units[a.unit]?.status === 'none' && 'No data now. '}{place(a.unit)}. {a.ack ? (a.ack.by === me.name ? 'You have it.' : `${a.ack.by} has it.`) : 'Nobody has it.'}</span></Link></li>)}</ul>
      : <>{!lost && <p>{calm(floor)}</p>}<p className={lost ? 'live lost' : 'live'}>{lost ? 'Not live, last reading' : 'Live, last reading'} {ago(quietFor)}</p></>}
    {on === false && <><p className="muted" style={{ marginTop: 18 }}>Notifications are off on this phone.</p><Link className="link" to="/phone/notifications">Turn on notifications</Link></>}
    <p className="muted" style={{ marginTop: 18 }}>Signed in as {me.name}. <button className="link" onClick={signOut}>Sign out</button></p>
  </>
}

export function PhoneAlert({ id }: { id: number }) {
  const { me, floor, lost, receivedAt } = useLive()
  const alert = useAlert(id)
  const { state, send } = useAcknowledge(alert && alert !== 'missing' ? alert : undefined)
  const back = <Link className="link" to="/phone">Back to alerts</Link>
  if (alert === null) return <>{back}<p role="status">Loading the alert.</p></>
  if (alert === 'missing') return <>{back}<h1>This alert does not exist</h1></>
  const a = alert, unit = floor.units[a.unit]
  const where = <><p><b>{place(a.unit, true).replace(/ of 4$/, ' of 4 from the left')}</b></p><Row unit={a.unit} /></>
  const reading = `${show(a.what, a.value)}, limit ${limitText(a)}`

  if (a.closed_at) {
    const k = { temp: 0, power: 1, fan: 2 }[a.what] as 0 | 1 | 2, now = unit?.readings?.[k]
    const was = { temp: 'It was too hot for', power: 'It drew too much power for', fan: 'The fan was slow for' }[a.what]
    return <>{back}<br /><State is="normal">Closed at {clock(a.closed_at, me.timezone)}</State>
      <h1 style={{ margin: '6px 0 2px' }}>{unit?.over[k] ? `${unitName(a.unit)} is over this limit again` : unit?.status === 'none' ? `${unitName(a.unit)} has no data now` : `${unitName(a.unit)} is back to normal`}</h1>
      <p>{now === undefined ? 'It has no current reading.' : `${show(a.what, now)}, limit ${unit?.limits[k][0]} ${show(a.what, now).split(' ')[1]}.`} {was} {minutes(Date.parse(a.closed_at) - Date.parse(a.opened_at))}.</p>
      <UnitChart alert={a} /><Link className="btn" to="/phone">Done</Link></>
  }
  const silent = unit?.status === 'none'
  return <>{back}<br />
    {a.ack || lost ? <State is={statusOf(a)}>{severityWord(a)}{lost ? ` at ${clock(receivedAt, me.timezone)}` : a.ack?.by === me.name ? ', taken by you' : `, ${a.ack?.by} has it`}</State> : <Severity alert={a} />}
    <h1 style={{ margin: '6px 0 2px' }}>{title(a)}</h1><p>{(lost || silent) && 'Last reading: '}{reading}</p>
    {silent && <p><State is="none">No data now. Its condition is unknown.</State></p>}
    {where}
    {a.ack ? <><p><State is="normal">{a.ack.by === me.name ? 'Everyone can see you have this' : `${a.ack.by} took this at ${clock(a.ack.at, me.timezone)}`}</State></p>
      <p className="muted">The alert closes by itself when the reading is back within its limit.</p></>
      : <>{state === 'failed' && <div role="alert"><p className="err"><b>Not sent. Others cannot see that you have this.</b></p><p>Nothing is queued. Try again when you have signal.</p></div>}
        <button className="btn" disabled={state === 'sending'} onClick={() => void send()}>{state === 'sending' ? 'Sending' : state === 'failed' ? 'Try again' : 'I’m on it'}</button></>}
    <AiOnPhone alert={a} />
    {hasProcedure(a) && <Link className="btn ghost" to={`/phone/alerts/${a.id}/procedure`}>Open procedure</Link>}
    <div style={{ marginTop: 18 }}><UnitChart alert={a} /></div>
  </>
}

function UnitChart({ alert }: { alert: Alert }) {
  return <Chart unit={alert.unit} what={alert.what} points={useHistory(alert.unit)} size="small" />
}

export function PhoneUnits() {
  const { floor, me, lost, quietFor } = useLive()
  const quiet = floor.units.filter((u) => u.status === 'none')
  return <><h1>Units</h1><p className={lost ? 'live lost' : 'live'} style={{ margin: '6px 0' }}>{24 - quiet.length} reporting · Updated {ago(quietFor)}</p>
    {quiet.length > 0 && <div className="bar">{quiet.map((u) => <span key={u.name}><b>{u.name} · No data</b>Last reading at {clock(u.last_seen, me.timezone, true)}.</span>)}</div>}
    <div data-units="live">{LANES.map((lane, l) => <div key={lane}><h2>Lane {lane}</h2><ul className="list">{floor.units.slice(l * 6, l * 6 + 6).map((u, k) => {
      const alert = floor.alerts.find((a) => a.unit === l * 6 + k)
      const body = <><span><b>{u.name}</b><span className="muted num">{u.readings ? `${show('temp', u.readings[0])} · ${show('power', u.readings[1])} · ${show('fan', u.readings[2])}` : `Last seen ${clock(u.last_seen, me.timezone, true)}`}</span></span>
        <State is={lost ? 'none' : u.status}>{lost ? 'Old reading' : WORD[u.status]}</State></>
      return <li key={u.name}>{alert ? <Link className="item" to={`/phone/alerts/${alert.id}`}>{body}</Link> : <div className="item">{body}</div>}</li>
    })}</ul></div>)}</div></>
}
