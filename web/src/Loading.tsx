import { type CSSProperties, useEffect, useState } from 'react'
import { TopBar } from './Desktop'
import { LOST_AFTER } from './live'
import { Link, Mark } from './parts'

/** Says that the page is on its way, and after a while that it takes longer than usual. */
function Connecting({ onRetry }: { onRetry?: () => void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => { const timer = setTimeout(() => setSlow(true), LOST_AFTER * 1000); return () => clearTimeout(timer) }, [])
  return <div className={slow ? 'bar connecting' : 'bar connecting calm'} role="status"><i aria-hidden="true" />
    <span><b>{slow ? 'This takes longer than usual' : 'Connecting to the live feed'}</b>{slow ? 'Setpoint keeps trying. Check your connection.' : 'Readings appear in a moment.'}</span>
    {slow && onRetry && <button className="btn ghost" onClick={onRetry}>Try now</button>}</div>
}

/** Before it is known who is signed in. */
export function Opening({ phone }: { phone: boolean }) {
  return <div className="device"><section data-screen="opening" className={phone ? 'phone bare on' : 'bare on'}>
    <div className="opening"><div className="wordmark"><Mark size={36} />Setpoint</div><Connecting /></div></section></div>
}

const Lines = ({ of }: { of: number[] }) => <>{of.map((width, i) => <div key={i} className="sk" style={{ width: `${width}%` }} />)}</>
const block = (height: CSSProperties['height']): CSSProperties => ({ height, borderRadius: 12, margin: '0 0 16px' })

/** The page's own frame with grey blocks where the readings will be. It never shows a number or a status. */
export function Loading({ path, phone, name, signOut, onRetry }: { path: string; phone: boolean; name: string; signOut: () => void; onRetry: () => void }) {
  if (phone) {
    return <div className="device"><section data-screen="loading" className="phone on"><Connecting onRetry={onRetry} />
      <div aria-hidden="true"><Lines of={[55]} />{[1, 2, 3, 4].map((i) => <div key={i} className="sk" style={block(72)} />)}</div></section>
      <nav className="tabs" aria-label="Main"><Link to="/phone">Alerts</Link><Link to="/phone/units">Units</Link></nav></div>
  }
  const [, first] = path.split('/')
  const page = first === 'alerts' || first === 'limits' || first === 'simulator' || first === 'site' ? first : 'overview'
  return <div className="device"><TopBar page={page} name={name} signOut={signOut}><span className="live lost">Connecting</span></TopBar>
    <section data-screen="loading" data-nav={page} className="on"><Connecting onRetry={onRetry} />
      <div aria-hidden="true">{page === 'overview' || page === 'simulator'
        ? <div className="split"><div className="sk" style={block('min(60vh, 640px)')} /><aside><Lines of={[50, 90, 75, 85, 60]} /></aside></div>
        : <><Lines of={[30]} />{[1, 2, 3, 4, 5].map((i) => <div key={i} className="sk" style={block(48)} />)}</>}</div></section></div>
}
