import { AiCause } from './Ai'
import { type Alert, go, useAlert, useClosed, useLive } from './live'
import { Frame } from './Desktop'
import { Link, LostBar, State, statusOf } from './parts'
import { after, clock, day, incidentTitle, laneOf, siteSummary, whatHappened, when } from './words'

const WEEK = 7 * 864e5

/** With no data arriving from any unit, the page never says how the site is. */
export function SiteSummary({ signOut }: { signOut: () => void }) {
  const { floor, lost } = useLive()
  const blind = lost || floor.units.every((u) => u.status === 'none')
  return <Frame page="site" screen={blind ? 'site-no-data' : 'site-summary'} stale={blind} signOut={signOut}>{blind ? <NoData /> : <Summary />}</Frame>
}

function NoData() {
  const { floor, lost, receivedAt, me, now, reconnect } = useLive()
  const seen = floor.units.map((u) => u.last_seen).sort().at(-1) ?? floor.at
  const since = lost && !floor.units.every((u) => u.status === 'none') ? new Date(receivedAt).toISOString() : seen
  const today = day(since, me.timezone, now) === 'Today'
  return <><h1 className="answer">We cannot tell whether the site is healthy. No readings since {today ? clock(since, me.timezone) : when(since, me.timezone, now)}.</h1>
    <p>This is a problem with the monitoring, not necessarily with the equipment. Ask the control room to check the floor.</p>
    <p><button className="btn ghost" onClick={reconnect}>Check again</button></p></>
}

function Summary() {
  const { floor, me, now } = useLive()
  const closed = useClosed()?.filter((a) => now - Date.parse(a.closed_at ?? '') < WEEK)
  const { answer, note } = siteSummary(floor)
  const row = (a: Alert) => {
    const to = `/site/incidents/${a.id}`, silent = floor.units[a.unit]?.status === 'none'
    return <tr key={a.id} className="go" onClick={() => go(to)}>
      <td><Link to={to} onClickCapture={(e) => e.stopPropagation()}><b>{incidentTitle(a)}</b></Link>
        {!a.closed_at && <><br /><State is={silent ? 'none' : statusOf(a)}>{silent ? 'Not reporting now' : 'Happening now'}</State></>}</td>
      <td>{day(a.opened_at, me.timezone, now)} {clock(a.opened_at, me.timezone)}</td>
      <td>{a.ack ? `${a.ack.by}, ${after(a, a.ack.at)}` : a.closed_at ? 'Nobody' : 'Not yet'}</td>
      <td>{a.closed_at ? after(a, a.closed_at).replace('a', 'A') : silent ? 'Unknown' : 'Not yet'}</td></tr>
  }
  return <><h1>Site summary</h1>
    <p className="answer">{answer}</p><p>{note}</p>
    <h2 style={{ marginTop: 32 }}>Incidents in the last 7 days</h2>
    <table><thead><tr><th>Incident</th><th>When</th><th>Picked up</th><th>Back to normal</th></tr></thead>
      <tbody className="num">{floor.alerts.map(row)}{closed?.map(row)}
        {!closed && <tr><td colSpan={4} role="status">Loading past incidents.</td></tr>}
        {closed && !closed.length && !floor.alerts.length && <tr><td colSpan={4}>No incidents in the last 7 days.</td></tr>}</tbody></table></>
}

export function Incident({ id }: { id: number }) {
  const { floor, me, now, lost } = useLive()
  const a = useAlert(id)
  const back = <Link className="link" to="/site">Back to site summary</Link>
  if (a === null) return <><LostBar />{back}<p role="status">Loading the incident.</p></>
  if (a === 'missing') return <>{back}<h1>This incident does not exist</h1><p>It may be more than 90 days old.</p></>
  const unit = floor.units[a.unit], live = !lost && unit?.status !== 'none'
  const at = (t: string) => when(t, me.timezone, now)
  return <><LostBar />{back}<h1>{incidentTitle(a)}</h1>
    <p className="muted" style={{ margin: '6px 0 24px' }}>Lane {laneOf(a.unit)}. Started {at(a.opened_at)}, {a.closed_at ? `back to normal ${at(a.closed_at)}` : live ? 'still happening' : 'and we cannot tell whether it is still happening'}.</p>
    <h2>What happened</h2><p>{whatHappened(a, unit?.usual_temp ?? 0, live)}</p>
    <AiCause alert={a} />
    <h2 style={{ marginTop: 24 }}>Who has it</h2><p>{a.ack ? `${a.ack.by} picked this up ${at(a.ack.at)}, ${after(a, a.ack.at)}.` : a.closed_at ? 'Nobody picked this up.' : lost ? 'Nobody had picked this up at the last reading.' : 'Nobody has picked this up yet.'}</p></>
}
