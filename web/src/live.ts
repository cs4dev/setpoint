import { createContext, useContext, useEffect, useState } from 'react'

export type What = 'temp' | 'power' | 'fan'
export type Status = 'critical' | 'warning' | 'normal' | 'none'
export type Fault = 'fan' | 'heat' | 'power' | 'silent'
type Three = [number, number, number]
export type Ack = { by: string; at: string }
export type Alert = {
  id: number; unit: number; what: What; severity: 1 | 2; value: number; limit: number
  opened_at: string; closed_at: string | null; ack: Ack | null
}
export type Unit = {
  name: string; status: Status; readings: Three | null; over: Three
  limits: [[number, number], [number, number], [number, number]]; last_seen: string
  /** Its limits are no longer the original ones. */
  own_limits: boolean
  /** Its temperature with nothing wrong, °C. */
  usual_temp: number
}
export type Simulation = {
  started_by: string; started_at: string; elapsed: number; speed: number; paused: boolean; over: boolean
  faults: { unit: number; fault: Fault; on: boolean; since: string }[]
  log: { at: string; text: string }[]
}
/** Written by AI: a suggestion, never a confirmed cause. */
export type Suggestion = {
  changed: string; causes: string[]; check_first: string; plain_cause: string
  read_from: string; read_to: string; written_at: string
}
export type Floor = {
  at: string; units: Unit[]; alerts: Alert[]; simulation: Simulation | null
  suggestions: Record<string, 'writing' | 'ready' | 'failed'>
  /** A mark for each procedure, which changes whenever the procedure does. */
  procedures: Record<string, string>
  drafts: Record<string, 'writing' | 'failed'>
}
type Signed = { by: string; at: string }
type Fed = { revision: string; panel: number; switch: number }
/** The steps for a slow cooling fan: drafted by AI, approved by a person. */
export type Procedure = {
  state: 'draft' | 'rejected' | 'approved' | 'review'; edit: number; written_at: string
  steps: { text: string; next: string | null; source: { label: string; text: string | null } | null; problem: string | null; removed: boolean; changed_by: string | null }[]
  gaps: string[]; stops: string[]; follows: Fed; current: Fed; drawing_changed: Signed | null; documents: string[]
  versions: (Signed & { withdrawn_at: string | null; done: number })[]; done: Signed[]; rejected: Signed | null
}
export type Me = { name: string; timezone: string; push_key: string; ai: boolean }

/** Seconds without an update before the feed counts as lost (SPEC section 3). */
export const LOST_AFTER = 10

export class ApiError extends Error {
  /** `fields` says what is wrong with each field of a form. */
  constructor(readonly status: number, message: string, readonly fields: Record<string, string> = {}) { super(message) }
}

/** Status 0 means the server could not be reached. */
export async function api<T = void>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    throw new ApiError(0, 'Setpoint cannot be reached. Check the connection and try again.')
  }
  if (response.status === 401 && path !== '/session') window.dispatchEvent(new Event('signed-out'))
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, data?.error ?? 'Something went wrong. Try again.', data?.fields)
  return data as T
}

export type Live = { me: Me; floor: Floor; receivedAt: number; now: number; lost: boolean; quietFor: number; reconnect: () => void }
export const LiveContext = createContext<Live | null>(null)
export function useLive(): Live {
  const live = useContext(LiveContext)
  if (!live) throw new Error('useLive needs a signed-in page')
  return live
}

/** The live feed. It reconnects by itself, and at once when a phone wakes up. */
export function useFeed() {
  const [state, setState] = useState<{ floor: Floor; receivedAt: number } | null>(null)
  const [now, setNow] = useState(Date.now)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let last = Date.now()
    let retry: ReturnType<typeof setTimeout> | undefined
    const again = () => setAttempt((n) => n + 1)
    const source = new EventSource('/api/events')
    source.onmessage = (event) => {
      last = Date.now()
      setNow(last)
      setState({ floor: JSON.parse(event.data), receivedAt: last })
    }
    source.onerror = () => {
      if (source.readyState !== EventSource.CLOSED) return
      // The server refused: either the session ended (api() reports that) or it is restarting.
      api('GET', '/alerts/closed').catch(() => {})
      retry = setTimeout(again, 3000)
    }
    const clock = setInterval(() => {
      setNow(Date.now())
      // A connection can die without an error, for example when a phone changes network.
      if (Date.now() - last > LOST_AFTER * 1000) again()
    }, 1000)
    const wake = () => { if (document.visibilityState === 'visible' && Date.now() - last > 3000) again() }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', again)
    // Browsers keep a page that was left in memory, with its connection open, and allow only six per site without HTTP/2.
    const leave = () => source.close()
    const back = (event: PageTransitionEvent) => { if (event.persisted) again() }
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', back)
    return () => {
      source.close(); clearInterval(clock); clearTimeout(retry)
      document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', again)
      window.removeEventListener('pagehide', leave); window.removeEventListener('pageshow', back)
    }
  }, [attempt])

  return { state, now, reconnect: () => setAttempt((n) => n + 1) }
}

/** Closed alerts, read again whenever the set of open alerts changes. Null until the first list arrives. */
export function useClosed(): Alert[] | null {
  const { floor } = useLive()
  const [closed, setClosed] = useState<Alert[] | null>(null)
  const open = floor.alerts.map((a) => a.id).sort().join()
  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const read = () => api<Alert[]>('GET', '/alerts/closed').then(
      (list) => { if (current) setClosed(list) },
      () => { if (current) timer = setTimeout(read, 3000) },
    )
    read()
    return () => { current = false; clearTimeout(timer) }
  }, [open])
  return closed
}

/** An open alert comes from the live feed; once it has closed, from the server's record. */
export function useAlert(id: number) {
  const { floor } = useLive()
  const open = floor.alerts.find((a) => a.id === id)
  const [last, setLast] = useState<Alert | 'missing' | null>(null)
  useEffect(() => { if (open) setLast(open) }, [open])
  const isOpen = open !== undefined
  useEffect(() => {
    if (isOpen) return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const read = () => api<Alert>('GET', `/alerts/${id}`).then((a) => { if (current) setLast(a) }, (e) => {
      if (!current) return
      if (e instanceof ApiError && e.status === 404) setLast('missing')
      else timer = setTimeout(read, 3000)
    })
    read()
    return () => { current = false; clearTimeout(timer) }
  }, [id, isOpen])
  return open ?? last
}

// ---- Address bar ----
export function go(path: string, replace = false) {
  window.history[replace ? 'replaceState' : 'pushState'](null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo(0, 0)
}
