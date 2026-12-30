import { StrictMode, useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import './approved.css'
import './app.css'
import { Alerts, Frame, Overview, SimulatorRunning, SimulatorSetup, UnitPage } from './Desktop'
import { Limits } from './Limits'
import { api, ApiError, go, LiveContext, LOST_AFTER, type Me, useFeed } from './live'
import { Loading, Opening } from './Loading'
import { PhoneAlert, PhoneAlerts, PhoneFrame, PhoneNotify, PhoneUnits } from './Phone'
import { Link } from './parts'
import { PhoneProcedure, ProcedurePage } from './Procedure'
import { notificationsOn, turnOff } from './push'
import { SignIn } from './SignIn'
import { Incident, SiteSummary } from './Site'

const usePath = () => useSyncExternalStore(
  (changed) => { window.addEventListener('popstate', changed); return () => window.removeEventListener('popstate', changed) },
  () => window.location.pathname,
)
const isPhone = () => matchMedia('(max-width: 700px)').matches || window.location.pathname.startsWith('/phone')

function App() {
  const [me, setMe] = useState<Me | null | 'unknown'>('unknown')
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    // Only a clear "not signed in" shows the sign-in page. Without signal, keep trying.
    const read = () => api<Me>('GET', '/session').then(setMe, (e) => {
      if (e instanceof ApiError && e.status === 401) setMe(null)
      else timer = setTimeout(read, 2000)
    })
    read()
    const out = () => setMe(null)
    const open = (e: MessageEvent) => { if (e.data?.open) go(new URL(e.data.open).pathname) }
    window.addEventListener('signed-out', out)
    navigator.serviceWorker?.addEventListener('message', open)
    return () => { clearTimeout(timer); window.removeEventListener('signed-out', out); navigator.serviceWorker?.removeEventListener('message', open) }
  }, [])

  if (me === 'unknown') return <Opening phone={isPhone()} />
  if (!me) {
    return <SignIn phone={isPhone()} onDone={async (me, toSite) => {
      if (toSite) go('/site', true)
      // A phone is asked about notifications once, unless a notification brought it here.
      if (isPhone() && ['/', '/phone'].includes(window.location.pathname) && !(await notificationsOn().catch(() => false))) go('/phone/notifications', true)
      setMe(me)
    }} />
  }
  return <SignedIn me={me} signOut={async () => {
    try {
      await api('DELETE', '/session')
    } catch (e) {
      // 401: another tab has already signed out.
      if (!(e instanceof ApiError && e.status === 401)) return window.alert('You are still signed in. Setpoint could not be reached. Try again.')
    }
    await turnOff().catch(() => {})
    go(isPhone() ? '/phone' : '/', true)
    setMe(null)
  }} />
}

function SignedIn({ me, signOut }: { me: Me; signOut: () => void }) {
  const { state, now, reconnect } = useFeed()
  const path = usePath()
  useEffect(() => { if (path === '/' && isPhone()) go('/phone', true) }, [path])
  if (!state) return <Loading path={path} phone={isPhone()} name={me.name} signOut={signOut} onRetry={reconnect} />
  const quietFor = now - state.receivedAt
  return <LiveContext value={{ me, ...state, now, quietFor, lost: quietFor > LOST_AFTER * 1000, reconnect }}>
    <Page path={path} signOut={signOut} />
  </LiveContext>
}

function Page({ path, signOut }: { path: string; signOut: () => void }) {
  const [, first, second, third, fourth] = path.split('/')
  const id = (text = '') => (/^\d{1,15}$/.test(text) ? Number(text) : -1)
  switch (path) {
    case '/': return <Frame page="overview" screen="overview" signOut={signOut}><Overview /></Frame>
    case '/alerts': return <Frame page="alerts" screen="alerts" signOut={signOut}><Alerts /></Frame>
    case '/limits': return <Frame page="limits" screen="limits" signOut={signOut}><Limits /></Frame>
    case '/simulator': return <Frame page="simulator" screen="simulator" signOut={signOut}><SimulatorSetup /></Frame>
    case '/simulator/running': return <Frame page="simulator" screen="simulator-running" signOut={signOut}><SimulatorRunning /></Frame>
    case '/site': return <SiteSummary signOut={signOut} />
    case '/phone': return <PhoneFrame tab="alerts" screen="phone-alerts"><PhoneAlerts signOut={signOut} /></PhoneFrame>
    case '/phone/units': return <PhoneFrame tab="units" screen="phone-units"><PhoneUnits /></PhoneFrame>
    case '/phone/notifications': return <PhoneNotify />
  }
  if (first === 'units' && !third && id(second) >= 0 && id(second) < 24) {
    return <Frame page="overview" screen="unit-live" signOut={signOut}><UnitPage key={second} unit={id(second)} /></Frame>
  }
  if (first === 'procedures' && !third && id(second) > 0) {
    return <Frame page="overview" screen="procedure" signOut={signOut}><ProcedurePage key={second} id={id(second)} /></Frame>
  }
  if (first === 'site' && second === 'incidents' && id(third) > 0) {
    return <Frame page="site" screen="incident" signOut={signOut}><Incident key={third} id={id(third)} /></Frame>
  }
  if (first === 'phone' && second === 'alerts' && id(third) > 0 && fourth === 'procedure') {
    return <PhoneFrame tab="alerts" screen="phone-procedure"><PhoneProcedure key={third} id={id(third)} /></PhoneFrame>
  }
  if (first === 'phone' && second === 'alerts' && id(third) > 0 && !fourth) {
    return <PhoneFrame tab="alerts" screen="phone-alert"><PhoneAlert key={third} id={id(third)} /></PhoneFrame>
  }
  return <div className="device"><section data-screen="not-found" className="bare on"><div className="form"><h1>This page does not exist</h1>
    <p style={{ margin: '10px 0 20px' }}>The address may be mistyped, or the unit may have been removed.</p>
    <Link className="btn" to="/">Go to the floor</Link></div></section></div>
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
