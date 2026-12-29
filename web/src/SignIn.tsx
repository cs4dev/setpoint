import { type FormEvent, useState } from 'react'
import blueprint from './blueprint.svg?raw'
import { api, ApiError, type Me } from './live'
import { Mark } from './parts'

export function SignIn({ phone, onDone }: { phone: boolean; onDone: (me: Me, toSite: boolean) => void }) {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [shown, setShown] = useState(false)
  const [error, setError] = useState<{ status: number; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const toSite = (e.nativeEvent as SubmitEvent).submitter?.id === 'to-site'
    setBusy(true)
    setError(null)
    try {
      onDone(await api<Me>('POST', '/session', { name, password }), toSite)
    } catch (e) {
      if (e instanceof ApiError) setError({ status: e.status, text: e.message })
      setPassword('')
    }
    setBusy(false)
  }

  const form = <form onSubmit={submit} noValidate>
    <h1>Sign in</h1>
    <p className="muted" style={{ margin: '8px 0 22px' }}>Your team sees your name when you {phone ? 'take' : 'acknowledge'} an alert.</p>
    <label className="field"><span>Your name</span>
      <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" maxLength={40} aria-invalid={error?.status === 422 || undefined} aria-describedby="problem" /></label>
    <div className="field"><label htmlFor="password"><span>Site password</span></label>
      <div className="secret"><input id="password" type={shown ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" aria-invalid={error?.status === 401 || undefined} aria-describedby="problem" />
        <button type="button" aria-label={shown ? 'Hide password' : 'Show password'} title={shown ? 'Hide password' : 'Show password'} onClick={() => setShown(!shown)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" /><circle cx="12" cy="12" r="3" />{shown && <path d="M4 4l16 16" />}</svg></button></div></div>
    <p className="err" id="problem" role="alert" style={{ marginBottom: error ? 14 : 0 }}>{error?.text}</p>
    <button className="btn" disabled={busy}>Sign in</button>{!phone && <>{' '}<button className="btn ghost" id="to-site" disabled={busy}>Sign in to site summary</button></>}
  </form>

  if (phone) {
    return <div className="device"><section data-screen="phone-login" className="phone bare form on">
      <div className="welcome"><div className="wordmark"><Mark size={36} />Setpoint</div><p>Clarity for critical infrastructure.</p></div>{form}
    </section></div>
  }
  return <div className="device">
    <div className="arrival"><div className="wordmark"><Mark size={38} />Setpoint</div>
      <p className="slogan">Clarity for critical<br />infrastructure.</p>
      <p className="intro">Monitor temperature, power draw and fan speed across your data center. See which unit needs attention and the likely cause.</p>
      <div dangerouslySetInnerHTML={{ __html: blueprint }} /></div>
    <section data-screen="login" className="bare on"><div className="form signin">{form}</div></section>
  </div>
}
