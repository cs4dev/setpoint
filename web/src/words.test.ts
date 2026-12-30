import { expect, test } from 'vitest'
import type { Alert, Floor, Unit } from './live'
import { after, clock, day, expectation, limitValue, place, savedLimits, siteSummary, unitName, whatHappened, when } from './words'

const units = Array.from({ length: 24 }, (_, i): Unit => ({
  name: unitName(i), status: 'normal', readings: [24, 6.8, 2500], over: [0, 0, 0], limits: [[27, 32], [8, 9.5], [1500, 1000]], last_seen: '', usual_temp: 24, own_limits: false,
}))

test('units and places are named as on the floor', () => {
  expect([unitName(9), place(9, true)]).toEqual(['Rack B-03', 'Lane B, position 3 of 4'])
  expect([unitName(11), place(11)]).toEqual(['Cooling B2', 'Lane B, right end of the row'])
})

test('times use the site time zone and the 24-hour clock', () => {
  expect(clock('2026-12-28T16:05:09Z', 'Asia/Singapore')).toBe('00:05')
  expect(clock('2026-12-28T06:05:09Z', 'Asia/Singapore', true)).toBe('14:05:09')
  const now = Date.parse('2026-12-28T17:00:00Z')
  expect(day('2026-12-28T16:30:00Z', 'Asia/Singapore', now)).toBe('Today')
  expect(day('2026-12-28T15:30:00Z', 'Asia/Singapore', now)).toBe('Yesterday')
  expect(day('2026-12-24T01:00:00Z', 'Asia/Singapore', now)).toBe('24 Dec')
})

test('the simulator says what a fault will do', () => {
  expect(expectation([], 'fan', units, false)).toBe('Pick at least one unit.')
  expect(expectation([9], 'power', units, false)).toContain('to 9.5 kW. That is over the warning limit, 8 kW.')
  expect(expectation([6, 11], 'fan', units, false)).toContain('Both cooling units in lane B')
})

test('saved limits are named, and say when units differ', () => {
  expect(savedLimits([[[27, 32], [8, 9.5], [1500, 1000]]])).toBe('Temperature 27 and 32 °C. Power draw 8 and 9.5 kW. Fan speed 1500 and 1000 rpm.')
  expect(savedLimits([[[27, 32], [8, 9.5], [1500, 1000]], [[27, 32], [8, 9.5], [900, 600]]])).toContain('Fan speed varies by unit.')
})

test('a typed limit is a plain number, and a thousands comma is never read as a decimal point', () => {
  expect(['27', '27.5', '27,5', '0', '1000'].map(limitValue)).toEqual([27, 27.5, 27.5, 0, 1000])
  expect(['1,000', '1,500', '-1', '', 'abc', '1e3', '1.2.3'].map(limitValue)).toEqual(Array(7).fill(null))
})

const alert = (unit: number, what: Alert['what'], more: Partial<Alert> = {}): Alert =>
  ({ id: unit * 3 + 1, unit, what, severity: 1, value: 28, limit: 27, opened_at: '2026-12-29T06:21:00Z', closed_at: null, ack: null, ...more })
const floor = (alerts: Alert[], silent: number[] = []): Floor => ({
  at: '', simulation: null, suggestions: {}, procedures: {}, drafts: {}, alerts,
  units: units.map((u, i) => (silent.includes(i) ? { ...u, status: 'none', readings: null } : alerts.some((a) => a.unit === i) ? { ...u, status: 'warning' } : u)),
})
const ack = { by: 'Marcus', at: '2026-12-29T06:23:30Z' }

test('the site summary answers first, in plain words', () => {
  expect(siteSummary(floor([]))).toEqual({ answer: 'The site is healthy. Every unit is within its limits.', note: 'All 24 units are reporting.' })
  expect(siteSummary(floor([alert(9, 'temp'), alert(11, 'fan')]))).toEqual({
    answer: 'Lane B needs attention. One rack is too hot and a cooling fan is running slowly.',
    note: 'Neither incident has been picked up. The other 22 units are within limits.',
  })
  const many = siteSummary(floor([alert(1, 'temp', { ack }), alert(2, 'temp'), alert(8, 'power')]))
  expect(many.answer).toBe('Lanes A and B need attention. Two racks are too hot and one unit draws too much power.')
  expect(many.note).toContain('1 of 3 incidents picked up so far.')
})

test('the site summary never calls the site healthy while a unit is silent', () => {
  expect(siteSummary(floor([], [3]))).toMatchObject({ answer: 'One unit is not reporting. We cannot tell what condition it is in.', note: 'The other 23 units are within limits.' })
  expect(siteSummary(floor([alert(9, 'temp')], [20, 21])).answer).toBe('Lanes B and D need attention. One rack is too hot and two units are not reporting.')
  // The alert of a silent unit is old: it is not told as a present condition.
  expect(siteSummary(floor([alert(9, 'temp')], [9]))).toMatchObject({ answer: 'One unit is not reporting. We cannot tell what condition it is in.', note: 'Nobody has picked this up yet. The other 23 units are within limits.' })
})

test('an incident is told in plain words, with its times', () => {
  expect(after(alert(9, 'temp'), ack.at)).toBe('after 2 min')
  expect(after(alert(9, 'temp'), '2026-12-29T06:21:20Z')).toBe('after less than a minute')
  expect(after(alert(9, 'temp'), '2026-12-29T07:26:00Z')).toBe('after 1 h 5 min')
  const now = Date.parse('2026-12-29T08:00:00Z')
  expect(when('2026-12-29T06:21:00Z', 'Asia/Singapore', now)).toBe('today at 14:21')
  expect(when('2026-12-24T01:12:00Z', 'Asia/Singapore', now)).toBe('on 24 Dec at 09:12')
  expect(whatHappened(alert(9, 'temp'), 24.4, true)).toBe('The air entering this rack is at 28.0 °C. It is usually about 24 °C. Equipment in the rack may slow down or switch off if it stays this hot.')
  expect(whatHappened(alert(9, 'temp'), 24.4, false)).toContain('At the last reading: the air entering this rack was at 28.0 °C.')
  expect(whatHappened(alert(11, 'fan', { value: 1190, limit: 900, closed_at: ack.at }), 18, true)).toBe('The fan in this cooling unit slowed to below its limit of 900 turns a minute. It was at 1190 turns a minute when the incident ended.')
})
