import { useCallback, useEffect, useState } from 'react'
import { type Alert, api, ApiError, go, type Procedure, useAlert, useLive } from './live'
import { Link, LostBar, State } from './parts'
import { clock, isCooling, limitText, severityWord, show, title, unitName } from './words'

export const hasProcedure = (a: Alert) => a.what === 'fan' && isCooling(a.unit)
const SAMPLE = 'Sample documents. Do not use these steps on real equipment.'

/** The steps, read again whenever the live feed says they changed. Undefined until they are here, null when there are none. */
function useProcedure(id: number) {
  const mark = useLive().floor.procedures[id]
  const [read, setRead] = useState<{ mark: string | undefined; procedure: Procedure | null }>()
  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const ask = () => api<Procedure | null>('GET', `/alerts/${id}/procedure`).then(
      (procedure) => { if (current) setRead({ mark, procedure }) },
      () => { if (current) timer = setTimeout(ask, 2000) },
    )
    ask()
    return () => { current = false; clearTimeout(timer) }
  }, [id, mark])
  return {
    procedure: read?.procedure,
    // Between the feed and the answer, the steps on screen may be withdrawn already.
    fresh: read !== undefined && read.mark === mark,
    show: useCallback((procedure: Procedure) => setRead((r) => ({ mark: r?.mark, procedure })), []),
  }
}

type Action = 'change' | 'remove' | 'restore' | 'approve' | 'reject' | 'done' | 'undo'
function useAct(id: number, p: Procedure | null | undefined, shown: (p: Procedure) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const edit = p?.edit
  return {
    busy, error,
    act: async (action: Action, step = 0, text = '') => {
      setBusy(true)
      setError('')
      try {
        shown(await api<Procedure>('POST', `/alerts/${id}/procedure/act`, { edit, action, step, text }))
        return true
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.')
        return false
      } finally { setBusy(false) }
    },
  }
}
type Act = ReturnType<typeof useAct>

function useDraft(id: number) {
  const [error, setError] = useState('')
  return {
    error,
    draft: () => api('POST', `/alerts/${id}/procedure`).then(() => { setError(''); return true }, (e) => {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.')
      return false
    }),
  }
}

/** On the unit page. Without an AI key there is nothing to offer, unless a procedure is there already. */
export function ProcedureButton({ alert }: { alert: Alert }) {
  const { floor, me } = useLive()
  const { error, draft } = useDraft(alert.id)
  const mark = floor.procedures[alert.id], to = `/procedures/${alert.id}`
  if (!hasProcedure(alert)) return null
  if (mark || floor.drafts[alert.id]) {
    const words = mark?.startsWith('Draft') ? 'Review the draft' : mark?.startsWith('Review') ? 'Procedure needs review' : 'Open procedure'
    return <Link className="btn ghost" style={{ marginTop: 8 }} to={to}>{words}</Link>
  }
  if (!me.ai) return null
  return <><button className="btn ghost" style={{ marginTop: 8 }} onClick={() => void draft().then((ok) => { if (ok) go(to) })}>Draft procedure</button>
    {error && <p className="err" role="alert">{error}</p>}</>
}

type Fed = Procedure['current']
/** The part of the drawing that matters: which panel and switch feed this fan. */
function Drawing({ of, unit, changed }: { of: Fed; unit: number; changed?: boolean }) {
  const line = changed ? 'var(--warn)' : 'var(--accent)', hot = changed ? 'hot' : undefined
  const upper = of.panel <= 2, y = upper ? 35 : 95, side = of.panel % 2 ? 1 : 2, name = unitName(unit).replace('Cooling ', '')
  return <svg className="draw" viewBox="0 0 320 130" role="img" aria-label={`Revision ${of.revision}: the ${unitName(unit)} fan is fed from panel P${of.panel}, switch ${of.switch}`}>
    <g fill="none" stroke="var(--none)" strokeWidth="1.6"><rect x="16" y="16" width="86" height="38" rx="4" /><rect x="16" y="76" width="86" height="38" rx="4" /><circle cx="268" cy="65" r="30" /></g>
    <path d={`M102 ${y}H138M162 ${y}H196V65H238M138 ${y}l22 -11`} fill="none" stroke={line} strokeWidth="2.4" />
    <text x="50" y="40" className={upper ? hot : undefined}>P{side}</text><text x="50" y="100" className={upper ? undefined : hot}>P{side + 2}</text>
    <text x="150" y={y + 23} textAnchor="middle" className={hot}>Switch {of.switch}</text><text x="268" y="62" textAnchor="middle">{name}</text><text x="268" y="78" textAnchor="middle">fan</text></svg>
}

const Stops = ({ of }: { of: Procedure }) => <div className="stops"><h2>Stop and call the control room if</h2><ul>{of.stops.map((s) => <li key={s}>{s}</li>)}</ul></div>

function Documents({ names, revision }: { names: string[]; revision: string }) {
  return <ul className="list docs">{names.map((d, i) => <li key={d}><b>{d}</b><span className="muted">Sample document{i === names.length - 1 && `, revision ${revision}`}</span></li>)}</ul>
}

/** Steps that nobody can change here. `except` leaves some out but keeps their numbers. */
function PlainSteps({ of, except }: { of: Procedure; except?: (s: Procedure['steps'][number]) => boolean }) {
  return <ol className="steps">{of.steps.filter((s) => !s.removed).map((s, n) => (except?.(s) ? null : <li key={n}><span className="no">{n + 1}</span><p>{s.text}</p><span /><span className="src muted">{s.source?.label}</span></li>))}</ol>
}

/** The engineer's page: write, review, approve, and review again when the drawing changes. */
export function ProcedurePage({ id }: { id: number }) {
  const { floor, me } = useLive()
  const alert = useAlert(id), { procedure: p, fresh, show: shown } = useProcedure(id)
  const doing = useAct(id, p, shown), again = useDraft(id)
  if (alert === null || p === undefined) return <p role="status">Loading the procedure.</p>
  if (alert === 'missing') return <><h1>This procedure does not exist</h1><p style={{ marginTop: 10 }}><Link className="link" to="/">Back to floor</Link></p></>
  const unit = alert.unit, at = (t: string) => clock(t, me.timezone), last = p?.versions.at(-1), writing = floor.drafts[id]
  const back = <Link className="link" to={`/units/${unit}`}>Back to {unitName(unit)}</Link>
  const reason = `For the alert: ${title(alert)}, since ${at(alert.opened_at)}${alert.closed_at ? `, closed at ${at(alert.closed_at)}` : ''}`
  const name = <h1>Restore the {unitName(unit)} fan</h1>
  const retry = (words: string) => alert.closed_at ? <p>The alert has closed, so no new draft is needed.</p>
    : <><button className="btn" onClick={() => void again.draft()}>{words}</button>{again.error && <p className="err" role="alert">{again.error}</p>}</>

  if (writing) {
    return <><LostBar /><div className="head"><div>{back}{name}<p className="muted">{reason}</p></div></div>
      {writing === 'writing' ? <div aria-busy="true"><p role="status">AI is writing steps from three site documents. This usually takes about ten seconds.</p>
        {[100, 92, 78, 86, 64].map((w) => <div key={w} className="sk" style={{ width: `${w}%` }} />)}</div>
        : <><h2>The draft could not be written</h2><p>The alert and the readings are not affected. The technician has not been sent any steps.</p>{retry('Try again')}</>}</>
  }
  if (!p) return <><LostBar /><div className="head"><div>{back}{name}<p className="muted">{reason}</p></div></div><p>Nobody has written this procedure yet.</p>{hasProcedure(alert) && me.ai && retry('Draft procedure')}</>
  if (p.state === 'rejected') {
    return <><LostBar /><div className="head"><div>{back}<h1>Draft rejected</h1><p className="muted">Restore the {unitName(unit)} fan. Rejected by {p.rejected?.by} at {at(p.rejected?.at ?? p.written_at)}.</p></div></div>
      <p>The technician was not sent any steps.</p>{retry('Write a new draft')}</>
  }
  if (p.state === 'draft') return <Draft p={p} unit={unit} back={back} name={name} reason={`${reason}. Draft written at ${at(p.written_at)}.`} doing={doing} fresh={fresh} />

  const error = doing.error && <p className="err" role="alert">{doing.error}</p>
  if (p.state === 'review') {
    const moved = p.steps.flatMap((s) => (s.next ? [s] : [])), numbers = p.steps.filter((s) => !s.removed)
    const which = moved.filter((s) => !s.removed).map((s) => numbers.indexOf(s) + 1)
    const list = which.length > 1 ? `Steps ${which.slice(0, -1).join(', ')} and ${which.at(-1)} name` : `Step ${which[0]} names`
    return <><LostBar /><div className="head"><div>{back}{name}<p className="muted">Version {p.versions.length} was approved by {last?.by} at {at(last?.at ?? p.written_at)}.</p></div><State is="warning">Needs review</State></div>
      <div className="bar"><b>The cooling drawing changed at {at(p.drawing_changed?.at ?? p.written_at)}</b>{which.length > 0 && `${list} the wrong panel or switch. `}This procedure is off the technician’s phone.</div>
      <div className="split"><div><h2>What changed in the drawing</h2>
        <div className="revs"><figure><figcaption>Revision {p.follows.revision}, used in version {p.versions.length}</figcaption><Drawing of={p.follows} unit={unit} /></figure>
          <figure><figcaption>Revision {p.current.revision}, current</figcaption><Drawing of={p.current} unit={unit} changed /></figure></div>
        {numbers.map((s, n) => s.next && <div key={n} style={{ marginTop: 26 }}><h2>Step {n + 1}</h2><div className="diff"><p><span>Version {p.versions.length}</span><del>{s.text}</del></p><p><span>Version {p.versions.length + 1}</span>{s.next}</p></div></div>)}
        <h2 style={{ marginTop: 26 }}>The other steps are unchanged</h2><PlainSteps of={p} except={(s) => s.next !== null} /></div>
        <aside className="stay"><h2>Your decision</h2><p>Version {p.versions.length + 1} uses revision {p.current.revision} of the drawing.</p>
          <p className="muted">When the drawing changed, {p.done.length ? `the technician had done ${p.done.length} of ${numbers.length} steps. Speak to them before you approve.` : 'the technician had not done any steps.'}</p>
          <button className="btn" disabled={doing.busy || !fresh} onClick={() => void doing.act('approve')}>Approve version {p.versions.length + 1}</button>{error}
          <p className="muted" style={{ marginTop: 12 }}>The technician starts again from step 1, because the power switch is different.</p></aside></div></>
  }
  const count = p.steps.filter((s) => !s.removed).length, done = p.done.at(-1)
  return <><LostBar /><div className="head"><div>{back}{name}<p className="muted">Version {p.versions.length}. Written by AI, approved by {last?.by} at {at(last?.at ?? p.written_at)}.</p></div><State is="normal">Approved</State></div>
    <div className="split"><div><p className="sample">{SAMPLE}</p><PlainSteps of={p} /><Stops of={p} /></div>
      <aside><h2>On the technician’s phone</h2><p>{done ? `${p.done.length} of ${count} steps done. Last one by ${done.by} at ${at(done.at)}.` : 'The steps are ready. None done yet.'}</p>
        <div className="decide"><h2>Depends on</h2><Documents names={p.documents} revision={p.follows.revision} />
          <p style={{ marginTop: 14 }}>If the drawing changes, this procedure is taken off the phone until someone reviews it.</p>
          <NewDrawing after={p.current.revision} /></div>
        {p.versions.length > 1 && <div className="decide"><h2>Earlier version{p.versions.length > 2 && 's'}</h2>{p.versions.slice(0, -1).map((v, i) => <p key={v.at}>Version {i + 1}, approved by {v.by} at {at(v.at)}.
          {v.withdrawn_at && ` Withdrawn at ${at(v.withdrawn_at)}, when the drawing changed.`} {v.done} step{v.done !== 1 && 's'} done.</p>)}</div>}
        <p className="muted" style={{ marginTop: 16 }}>Setpoint records the name used at sign-in. It does not check who the person is.</p></aside></div></>
}

function NewDrawing({ after }: { after: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  return <><button className="btn ghost" disabled={state === 'busy'} onClick={() => { setState('busy'); void api('POST', '/drawing', { after }).then(() => setState('idle'), () => setState('failed')) }}>Simulate a new drawing</button>
    {state === 'failed' && <p className="err" role="alert">The drawing was not changed. Try again.</p>}</>
}

function Draft({ p, unit, back, name, reason, doing, fresh }: {
  p: Procedure; unit: number; back: React.ReactNode; name: React.ReactNode; reason: string; doing: Act; fresh: boolean
}) {
  const [picked, setPicked] = useState(0)
  const [editing, setEditing] = useState<{ step: number; text: string } | null>(null)
  const kept = p.steps.flatMap((s, i) => (s.removed ? [] : [{ ...s, i }]))
  const chosen = kept.find((s) => s.i === picked) ?? kept[0]
  const flagged = kept.flatMap((s, n) => (s.problem ? [n + 1] : []))
  const busy = doing.busy || !fresh
  return <><LostBar /><div className="head"><div>{back}{name}<p className="muted">{reason}</p></div><span className="tag">AI draft, not approved</span></div>
    <div className="split"><div><p className="sample">{SAMPLE}</p>
      <ol className="steps">{kept.map((s, n) => <li key={s.i} className={s.problem ? 'flag' : s === chosen ? 'sel' : ''}><span className="no">{n + 1}</span>
        {editing?.step === s.i ? <form onSubmit={(e) => { e.preventDefault(); void doing.act('change', s.i, editing.text.replace(/\s+/g, ' ')).then((ok) => { if (ok) setEditing(null) }) }}>
          <textarea autoFocus aria-label={`Step ${n + 1}`} maxLength={300} value={editing.text} onChange={(e) => setEditing({ step: s.i, text: e.target.value })} />
          <button className="btn" disabled={busy || !editing.text.trim()}>Save step</button> <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button></form> : <p>{s.text}</p>}
        <span className="acts">{editing?.step !== s.i && <>
          {s.source && <button className="link" disabled={busy} aria-label={`Edit step ${n + 1}`} onClick={() => { setPicked(s.i); setEditing({ step: s.i, text: s.text }) }}>Edit</button>}
          <button className="link" disabled={busy} aria-label={`Remove step ${n + 1}`} onClick={() => void doing.act('remove', s.i)}>Remove</button></>}</span>
        <span className="src">{s.source && <button className="link" aria-pressed={s === chosen} onClick={() => setPicked(s.i)}>{s.source.label}</button>}
          {s.changed_by && <span className="muted"> · Changed by {s.changed_by}</span>}{s.problem && <State is="warning">{s.problem}</State>}</span></li>)}</ol>
      {p.steps.map((s, i) => s.removed && <p key={i} className="muted">“{s.text}” was removed. <button className="link" disabled={busy} onClick={() => void doing.act('restore', i)}>Put it back</button></p>)}
      <Stops of={p} /></div>
      <aside className="stay">{chosen && <><h2>Step {kept.indexOf(chosen) + 1} comes from</h2>
        {chosen.source ? <><p><b>{chosen.source.label}</b></p>{chosen.source.text ? <p className="quote">“{chosen.source.text}”</p> : <Drawing of={p.current} unit={unit} />}</> : <p>No section of the site documents supports this step. Remove it before you approve.</p>}</>}
        <div className="decide"><h2>Your decision</h2>
          {flagged.length > 0 && <p><b>{flagged.length > 1 ? `Steps ${flagged.slice(0, -1).join(', ')} and ${flagged.at(-1)} need` : `Step ${flagged[0]} needs`} attention.</b> Correct or remove {flagged.length > 1 ? 'them' : 'it'} before you approve.</p>}
          {p.gaps.map((g) => <p key={g}><b>A step for {g} is missing.</b> Put it back, or reject the draft.</p>)}
          {!flagged.length && !p.gaps.length && <p>{editing ? 'Save or cancel your change first.' : 'Every step names a document. Check that no step says more than its document does.'}</p>}
          <button className="btn" disabled={busy || editing !== null || flagged.length > 0 || p.gaps.length > 0} onClick={() => void doing.act('approve')}>Approve</button>{' '}
          <button className="btn ghost" disabled={busy} onClick={() => void doing.act('reject')}>Reject</button>
          {doing.error && <p className="err" role="alert">{doing.error}</p>}
          <p className="muted" style={{ marginTop: 12 }}>The technician sees nothing until you approve.</p></div></aside></div></>
}

/** The technician's page: only approved steps, one at a time. */
export function PhoneProcedure({ id }: { id: number }) {
  const { floor, me, lost, receivedAt } = useLive()
  const alert = useAlert(id), { procedure: p, fresh, show: shown } = useProcedure(id)
  const { busy, error, act } = useAct(id, p, shown)
  if (alert === null || p === undefined) return <p role="status">Loading the steps.</p>
  const back = <Link className="link" to={`/phone/alerts/${id}`}>Back to alert</Link>
  if (alert === 'missing') return <><Link className="link" to="/phone">Back to alerts</Link><h1>This alert does not exist</h1></>
  const unit = unitName(alert.unit), last = p?.versions.at(-1)
  if (!p || !last || p.state === 'draft' || p.state === 'rejected') {
    return <>{back}<h1 style={{ margin: '2px 0 8px' }}>No approved steps yet</h1><p>The control room has not approved a procedure for the {unit} fan. It appears here once they do.</p><p><b>Do not switch anything off until then.</b></p></>
  }
  const steps = p.steps.filter((s) => !s.removed), n = p.done.length
  if (p.state === 'review') {
    return <>{back}<div className="bar crit" role="alert" style={{ marginTop: 6 }}><b>Stop work</b>These steps are no longer approved.</div>
      <h1 style={{ margin: '0 0 8px' }}>The cooling drawing changed</h1><p>The steps named the wrong switch for the {unit} fan.</p>
      <p><b>Leave everything as it is and call the control room.</b> Tell them which steps you finished.</p>
      <p>{n ? `You finished ${n === 1 ? 'step 1' : `steps 1 to ${n}`}.` : 'You had not finished any steps.'}</p><p className="muted">New steps appear here when the control room approves them.</p></>
  }
  const undo = <button className="link" disabled={busy || !fresh} onClick={() => void act('undo')}>Undo step {n}</button>
  if (n === steps.length && !lost) {
    const u = floor.units[alert.unit], rpm = u?.readings?.[2], closed = alert.closed_at !== null
    return <>{back}<br /><State is={closed ? 'normal' : 'warning'}>All steps done</State>
      <h1 style={{ margin: '6px 0 8px' }}>{closed ? `${unit} fan is back to normal` : `${unit} fan is still slow`}</h1>
      <p>{rpm === undefined ? 'It has no current reading.' : `${show('fan', rpm)}, limit ${closed ? `${u?.limits[2][0]} rpm` : limitText(alert)}.`} {alert.closed_at && `The alert closed at ${clock(alert.closed_at, me.timezone)}.`}</p>
      {closed ? <Link className="btn" to="/phone">Done</Link> : <><p>The {severityWord(alert).toLowerCase()} alert closes by itself when the fan is fast enough. If it stays slow, call the control room.</p>{undo}</>}
      {error && <p className="err" role="alert">{error}</p>}</>
  }
  return <>{back}
    {lost && <div className="bar" role="status" style={{ marginTop: 6 }}><b>These steps may have changed</b>Check with the control room before you switch anything.</div>}
    <h1 style={{ margin: '2px 0 4px' }}>Restore the {unit} fan</h1>
    <p className="muted">Version {p.versions.length}, {lost ? `last checked at ${clock(receivedAt, me.timezone)}. Steps cannot be ticked off until the signal is back.` : `approved by ${last.by} at ${clock(last.at, me.timezone)}. ${n} of ${steps.length} done.`}</p>
    {p.versions.length > 1 && n === 0 && !lost && <div className="bar" role="status"><b>New steps</b>The drawing changed. Start again from step 1.</div>}
    <p className="sample">{SAMPLE}</p><Stops of={p} />
    <ol className="steps">{steps.map((s, i) => <li key={i} className={i < n ? 'past' : i === n ? 'now' : ''}>
      <span className="no">{i < n ? <State is="normal"><span className="gone">Done</span></State> : i + 1}</span>
      <div><p>{i === n ? <b>{s.text}</b> : s.text}</p><span className="muted">{s.source?.label}</span>{i === n - 1 && !lost && <><br />{undo}</>}</div>
      {i === n && !lost && <><button className="btn" disabled={busy || !fresh} onClick={() => void act('done')}>Step {i + 1} done</button>{error && <p className="err" role="alert" style={{ gridColumn: '1/-1' }}>{error}</p>}</>}</li>)}</ol></>
}
