import type { Alert, Fault, Floor, Simulation, Unit, What } from './live'

export const WHATS: What[] = ['temp', 'power', 'fan']
export const SIGN = { temp: '°C', power: 'kW', fan: 'rpm' } as const
export const LABEL = { temp: 'Temperature', power: 'Power draw', fan: 'Fan speed' } as const
export const FAULT: Record<Fault, string> = { fan: 'fan slows down', heat: 'overheating', power: 'power spike', silent: 'stops reporting' }
export const LANES = ['A', 'B', 'C', 'D'] as const

export const show = (what: What, v: number) => `${what === 'fan' ? Math.round(v) : v.toFixed(1)} ${SIGN[what]}`
export const isCooling = (unit: number) => unit % 6 === 0 || unit % 6 === 5
export const laneOf = (unit: number) => LANES[Math.floor(unit / 6)] ?? 'A'

export function unitName(unit: number) {
  const n = unit % 6
  return n === 0 ? `Cooling ${laneOf(unit)}1` : n === 5 ? `Cooling ${laneOf(unit)}2` : `Rack ${laneOf(unit)}-0${n}`
}

export function place(unit: number, long = false) {
  const n = unit % 6
  return `Lane ${laneOf(unit)}` + (isCooling(unit) ? `, ${n ? 'right' : 'left'} end of the row` : `, position ${n}${long ? ' of 4' : ''}`)
}

export const title = (a: Alert) => unitName(a.unit) + { temp: ' is too hot', power: ' draws too much power', fan: ' fan is slow' }[a.what]
export const limitText = (a: Alert) => `${a.limit} ${SIGN[a.what]}`
export const crossed = (a: Alert) => `${LABEL[a.what]} ${a.what === 'fan' ? 'below' : 'above'} ${limitText(a)}`
export const severityWord = (a: Alert) => (a.severity === 2 ? 'Critical' : 'Warning')

export function minutes(ms: number) {
  const m = Math.floor(ms / 60000)
  if (m < 1) return 'less than a minute'
  if (m < 60) return m === 1 ? '1 minute' : `${m} minutes`
  const h = Math.floor(m / 60)
  return `${h} h ${m % 60} min`
}
export function age(ms: number) {
  const m = Math.floor(ms / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}
export const ago = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000))
  return s < 60 ? `${s} s ago` : `${Math.floor(s / 60)} min ago`
}

/** Times always use the site's own time zone and the 24-hour clock. */
export function clock(at: string | number, zone: string, seconds = false) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(seconds && { second: '2-digit' }),
  }).format(new Date(at))
}
export function day(at: string, zone: string, now: number) {
  const key = (t: string | number) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(t))
  if (key(at) === key(now)) return 'Today'
  if (key(at) === key(now - 864e5)) return 'Yesterday'
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'short' }).format(new Date(at))
}

/** "today at 14:21" or "on 24 Dec at 09:12", for use inside a sentence. */
export function when(at: string, zone: string, now: number) {
  const on = day(at, zone, now)
  return `${/^[TY]/.test(on) ? on.toLowerCase() : `on ${on}`} at ${clock(at, zone)}`
}

export function counts(units: Unit[]) {
  return (['critical', 'warning', 'none', 'normal'] as const)
    .map((status) => ({ status, n: units.filter((u) => u.status === status).length }))
    .filter((c) => c.n)
}
export const openWords = (n: number) => (n ? `${n} open alert${n === 1 ? '' : 's'}` : 'No open alerts')
export const calm = (floor: Floor) => floor.units.some((u) => u.status === 'none')
  ? 'Every unit that is reporting is within its limits.' : 'All 24 units are within their limits.'

// ---- The facility manager's words ----
export const incidentTitle = (a: Alert) => unitName(a.unit) + { temp: ' too hot', power: ' drew too much power', fan: ' fan slow' }[a.what]
/** How long after the incident began, for example "after 2 min". */
export function after(a: Alert, at: string) {
  const ms = Date.parse(at) - Date.parse(a.opened_at)
  return `after ${ms < 60000 ? 'less than a minute' : age(ms)}`
}
const join = (list: string[]) => list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? ''
const many = (n: number) => ['', '', 'two', 'three', 'four', 'five', 'six'][n] || String(n)

/** The first lines of the site summary. A silent unit's old alert is not a present condition, so it counts as not reporting. */
export function siteSummary({ units, alerts }: Floor): { answer: string; note: string } {
  const silent = units.flatMap((u, i) => (u.status === 'none' ? [i] : [])), quiet = silent.length
  const open = alerts.filter((a) => !silent.includes(a.unit))
  const part = (list: Alert[], one: string, more: string) => (list.length ? [list.length === 1 ? one : `${many(list.length)} ${more}`] : [])
  const hot = open.filter((a) => a.what === 'temp'), slow = open.filter((a) => a.what === 'fan')
  const parts = [
    ...part(hot.filter((a) => !isCooling(a.unit)), 'one rack is too hot', 'racks are too hot'),
    ...part(hot.filter((a) => isCooling(a.unit)), 'a cooling unit is too hot', 'cooling units are too hot'),
    ...part(slow, slow.some((a) => isCooling(a.unit)) ? 'a cooling fan is running slowly' : 'a rack fan is running slowly', 'fans are running slowly'),
    ...part(open.filter((a) => a.what === 'power'), 'one unit draws too much power', 'units draw too much power'),
    ...(quiet ? [quiet === 1 ? 'one unit is not reporting' : `${many(quiet)} units are not reporting`] : []),
  ]
  const say = join(parts), sentence = say.charAt(0).toUpperCase() + say.slice(1) + '.'
  const lanes = LANES.filter((lane) => [...open.map((a) => a.unit), ...silent].some((unit) => laneOf(unit) === lane))
  const n = alerts.length, had = alerts.filter((a) => a.ack).length
  const picked = !n ? '' : !had ? (n === 1 ? 'Nobody has picked this up yet.' : n === 2 ? 'Neither incident has been picked up.' : `None of the ${n} incidents has been picked up.`)
    : had === n ? `Someone has picked up ${n === 1 ? 'the incident' : 'every incident'}.` : `${had} of ${n} incidents picked up so far.`
  const fine = units.filter((u) => u.status === 'normal').length
  const rest = fine === 24 ? 'All 24 units are reporting.' : fine === 1 ? 'The other unit is within its limits.' : fine ? `The other ${fine} units are within limits.` : ''
  return {
    answer: open.length ? `${lanes.length > 1 ? `Lanes ${join([...lanes])} need` : `Lane ${lanes[0]} needs`} attention. ${sentence}`
      : quiet ? `${sentence} We cannot tell what condition ${quiet === 1 ? 'it is' : 'they are'} in.` : 'The site is healthy. Every unit is within its limits.',
    note: [picked, rest].filter(Boolean).join(' '),
  }
}

/** What happened, for someone who does not know the equipment. `usual` is the unit's temperature with nothing wrong. */
export function whatHappened(a: Alert, usual: number, live: boolean) {
  const kind = isCooling(a.unit) ? 'cooling unit' : 'rack', now = show(a.what, a.value).replace('rpm', 'turns a minute')
  const limit = limitText(a).replace('rpm', 'turns a minute')
  const air = isCooling(a.unit) ? 'The air at this cooling unit' : 'The air entering this rack'
  if (a.closed_at) {
    return {
      temp: `${air} went above its limit of ${limit}. It was at ${now} when the incident ended.`,
      power: `This ${kind} drew more power than its limit of ${limit}. It was at ${now} when the incident ended.`,
      fan: `The fan in this ${kind} slowed to below its limit of ${limit}. It was at ${now} when the incident ended.`,
    }[a.what]
  }
  const is = live ? 'is' : 'was'
  const what = {
    temp: `${air} ${is} at ${now}. It is usually about ${Math.round(usual)} °C.`,
    power: `This ${kind} ${live ? 'draws' : 'drew'} ${now}. Its ${severityWord(a).toLowerCase()} limit is ${limit}.`,
    fan: `The fan in this ${kind} ${is} running at ${now}. Its ${severityWord(a).toLowerCase()} limit is ${limit}.`,
  }[a.what]
  const risk = {
    temp: isCooling(a.unit) ? 'The racks near it may get too hot if this goes on.' : 'Equipment in the rack may slow down or switch off if it stays this hot.',
    power: '',
    fan: isCooling(a.unit) ? 'A slow fan sends less cold air to the racks near it.' : 'A slow fan moves less cold air through the rack.',
  }[a.what]
  return `${live ? '' : 'At the last reading: '}${live ? what : what.charAt(0).toLowerCase() + what.slice(1)}${risk && ` ${risk}`}`
}

export const simulatedTime = (sim: Simulation) => new Date(sim.started_at).getTime() + sim.elapsed * 1000
export function faultNames(sim: Simulation) {
  const on = sim.faults.filter((f) => f.on)
  if (!on.length) return sim.over ? 'Recovered' : 'Recovering'
  return on.length > 2 ? `${on.length} faults running` : on.map((f) => `${unitName(f.unit)}: ${FAULT[f.fault]}`).join(', ')
}

/** Reads "27", "27.5" or "27,5". "1,000" is refused: it could mean 1 or 1000. */
export const limitValue = (text: string) => (/^\d+([.,]\d+)?$/.test(text) && !/,\d{3}$/.test(text) ? Number(text.replace(',', '.')) : null)

/** The limits of the units that were just saved. */
export const savedLimits = (limits: [number, number][][]) => WHATS.map((what, k) => {
  const pairs = new Set(limits.map((l) => l[k]?.join(' and ')))
  return `${LABEL[what]} ${pairs.size === 1 ? `${[...pairs][0]} ${SIGN[what]}` : 'varies by unit'}.`
}).join(' ')

/** What the simulator page says will happen, before a fault starts. */
export function expectation(picked: number[], fault: Fault, units: Unit[], running: boolean) {
  const n = picked.length, first = picked[0]
  if (first === undefined) return 'Pick at least one unit.'
  const name = unitName(first)
  if (fault === 'silent') {
    return (n === 1 ? `${name} shows No data` : `${n} units show No data`) + ' after 30 seconds of simulated time.' +
      (running ? '' : n < 24 ? ` The other ${24 - n} keep reporting.` : ' The whole floor goes silent.')
  }
  if (fault === 'power') {
    const jump = (i: number) => Math.round((units[i]?.readings?.[1] ?? 0) * 14) / 10
    const limits = (i: number) => units[i]?.limits[1] ?? [Infinity, Infinity]
    if (n > 1) return `${picked.filter((i) => jump(i) > limits(i)[0]).length} of these ${n} units go over a power limit.`
    const kw = jump(first), [warning, critical] = limits(first)
    return `Power draw goes from ${units[first]?.readings?.[1]?.toFixed(1) ?? '?'} to ${kw.toFixed(1)} kW. ` + (kw > critical
      ? `That is over the critical limit, ${critical} kW.` : kw > warning
        ? `That is over the warning limit, ${warning} kW.` : `That stays within the ${warning} kW limit, so no power alert opens.`)
  }
  const both = LANES.filter((_, i) => picked.includes(i * 6) && picked.includes(i * 6 + 5))
  if (both.length) return `Both cooling units in lane ${both.join(' and ')} are affected, so every rack there heats up.`
  if (picked.some(isCooling)) return `The racks nearest ${n === 1 ? name : 'the affected cooling units'} warm up first, and alerts open within a few minutes of simulated time.`
  if (n > 1) return `These ${n} racks heat up, and alerts open within a few minutes of simulated time.`
  return fault === 'fan' ? `${name} warms up as its fan slows, and alerts open within a few minutes of simulated time.` : `${name} heats up quickly and warms the racks beside it.`
}
