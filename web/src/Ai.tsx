import { useEffect, useState } from 'react'
import { type Alert, api, type Suggestion, useLive } from './live'
import { clock } from './words'

/** The live feed says how far a suggestion is. Its text is read once it is there. */
function useSuggestion(a: Alert): 'loading' | 'writing' | 'failed' | 'none' | Suggestion {
  const state = useLive().floor.suggestions[a.id]
  const [text, setText] = useState<Suggestion | null>()
  useEffect(() => {
    if (state === 'writing' || state === 'failed') return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const read = () => api<Suggestion | null>('GET', `/alerts/${a.id}/suggestion`).then(
      (found) => { if (current) setText(found) },
      () => { if (current) timer = setTimeout(read, 3000) },
    )
    read()
    return () => { current = false; clearTimeout(timer) }
  }, [a.id, state])
  if (state === 'writing' || state === 'failed') return state
  return text === undefined ? 'loading' : text ?? 'none'
}

function Retry({ alert, link }: { alert: Alert; link?: boolean }) {
  const [failed, setFailed] = useState(false)
  return <><button className={link ? 'link' : 'btn ghost'} aria-label="Try again: AI suggestion"
    onClick={() => void api('POST', `/alerts/${alert.id}/suggestion`).then(() => setFailed(false), () => setFailed(true))}>Try again</button>
    {failed && <p className="err" role="alert">Setpoint could not be reached.</p>}</>
}

const Causes = ({ of }: { of: Suggestion }) => <ol>{of.causes.map((c) => <li key={c}>{c}</li>)}</ol>

/** On the unit page. */
export function AiSummary({ alert }: { alert: Alert }) {
  const { me } = useLive(), s = useSuggestion(alert)
  if (s === 'none') return null
  return <div className="ai" aria-busy={s === 'writing' || undefined}><h2>AI summary</h2>
    {s === 'loading' ? <p className="muted">Loading the summary.</p>
      : s === 'writing' ? <><p className="muted" role="status">Reading the last 30 minutes. This usually takes a few seconds.</p><div className="sk" /><div className="sk" style={{ width: '92%' }} /><div className="sk" style={{ width: '64%' }} /></>
        : s === 'failed' ? <><p>The summary could not be written. The alert and the readings are not affected.</p><Retry alert={alert} /></>
          : <><span className="tag">Suggestion, not confirmed</span><p>{s.changed}</p><b>{s.causes.length > 1 ? 'Likely causes' : 'Likely cause'}</b><Causes of={s} />
            <b>Check first</b><p>{s.check_first}</p>
            <p className="muted">Written {clock(s.written_at, me.timezone)} from readings {clock(s.read_from, me.timezone)} to {clock(s.read_to, me.timezone)}.</p></>}</div>
}

export function AiOnPhone({ alert }: { alert: Alert }) {
  const s = useSuggestion(alert)
  if (s === 'none' || s === 'loading') return null
  return <div className="ai" aria-busy={s === 'writing' || undefined}>
    {s === 'writing' ? <p className="muted" role="status">AI is writing a suggestion. You can start without it.</p>
      : s === 'failed' ? <><p>The AI suggestion could not be written. The alert is not affected.</p><Retry alert={alert} /></>
        : <><span className="tag">AI suggestion · Unconfirmed</span><h2>Check first</h2><p>{s.check_first}</p><h2>Possible cause{s.causes.length > 1 && 's'}</h2><Causes of={s} /></>}</div>
}

/** One cause in plain words, for the facility manager. */
export function AiCause({ alert }: { alert: Alert }) {
  const s = useSuggestion(alert)
  return <><h2 style={{ marginTop: 24 }}>What may have caused it</h2>
    {typeof s === 'object' ? <><span className="tag">AI suggestion, not confirmed</span><p>{s.plain_cause}</p></>
      : s === 'failed' ? <><p>The AI suggestion could not be written.</p><Retry alert={alert} link /></>
        : <p>{{ writing: 'AI is writing a suggestion.', loading: 'Loading.', none: 'No cause was suggested for this incident.' }[s]}</p>}</>
}

/** In the list beside a running simulation. */
export function AiWhy({ alert }: { alert: Alert }) {
  const s = useSuggestion(alert)
  if (typeof s !== 'object') return null
  return <span className="why"><span className="tag">AI suggestion, not confirmed</span>{s.causes[0]} {s.check_first}</span>
}
