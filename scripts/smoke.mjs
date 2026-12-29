// Boots the built server on a throwaway database and plays the demo through its API.
import { spawn, execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'

const PORT = process.env.SMOKE_PORT ?? '8791', at = `http://127.0.0.1:${PORT}`, bin = 'server/target/debug/setpoint'
const password = 'smoke test password', name = `setpoint_smoke_${process.pid}`
const sql = (q) => execFileSync('docker', ['compose', 'exec', '-T', 'db', 'psql', '-qAt', '-U', 'setpoint', '-d', 'postgres', '-c', q], { encoding: 'utf8' })
const databaseUrl = readFileSync('.env', 'utf8').match(/^DATABASE_URL=(.*)$/m)[1].replace(/\/setpoint$/, `/${name}`)
const hash = (p) => execFileSync(bin, ['hash-password'], { input: p, encoding: 'utf8' }).trim()

/** A stand-in for the AI service: free, and it shows what is sent. */
const asked = [], text = { changed: 'It got hotter.', causes: ['The rack may be overloaded.'], check_first: 'Check Rack B-03.', plain_cause: 'The rack may be overloaded.' }
let aiWorks = false
const ai = createServer(async (request, response) => {
  let body = ''; for await (const part of request) body += part
  asked.push({ body, key: request.headers['x-api-key'] ?? request.headers.authorization?.replace('Bearer ', '') })
  response.writeHead(aiWorks ? 200 : 400, { 'content-type': 'application/json' })
  response.end(JSON.stringify(aiWorks ? {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null,
    content: [{ type: 'text', text: JSON.stringify(text) }], usage: { input_tokens: 1, output_tokens: 1 },
  } : { type: 'error', error: { type: 'invalid_request_error', message: 'no' } }))
}).listen(0, '127.0.0.1')
await once(ai, 'listening')
const env = { ...process.env, PORT, BIND: '127.0.0.1', PUBLIC_URL: 'http://localhost', DATABASE_URL: databaseUrl, SITE_PASSWORD_HASH: hash(password), WEB_DIST: 'web/dist',
  ANTHROPIC_API_KEY: 'smoke-test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${ai.address().port}` }

let server
async function boot(extra = {}) {
  server = spawn(bin, { env: { ...env, ...extra }, stdio: ['ignore', 'inherit', 'inherit'] })
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error('the server stopped')
    if ((await fetch(`${at}/api/health`).catch(() => null))?.ok) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('the server did not start')
}
async function stop() { if (server?.exitCode === null) { server.kill('SIGTERM'); await once(server, 'exit') } }

const call = (cookie, method, path, body, headers = {}) => fetch(`${at}/api${path}`, {
  method, headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }), ...headers }, body: body && JSON.stringify(body),
})
async function signIn(person) {
  const r = await call('', 'POST', '/session', { name: person, password })
  assert.equal(r.status, 200)
  const set = r.headers.get('set-cookie')
  assert.match(set, /HttpOnly/i); assert.match(set, /SameSite=Lax/i)
  return set.split(';')[0]
}
/** Reads the live feed until `ready` is true for a floor. */
async function until(cookie, what, ready) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(new Error(`timed out waiting for ${what}`)), 15000)
  try {
    const r = await fetch(`${at}/api/events`, { headers: { cookie }, signal: stop.signal })
    let text = ''
    for await (const part of r.body.pipeThrough(new TextDecoderStream())) {
      text += part
      const lines = text.split('\n'); text = lines.pop()
      for (const e of lines) if (e.startsWith('data:')) { const floor = JSON.parse(e.slice(5)); if (ready(floor)) return floor }
    }
  } finally { clearTimeout(timer); stop.abort() }
}
const ok = (text) => console.log(`    ${text}`)

try {
  sql(`CREATE DATABASE ${name}`)
  await boot()
  for (const [method, path] of [['GET', '/session'], ['GET', '/events'], ['GET', '/alerts/closed'], ['GET', '/alerts/1'], ['GET', '/alerts/1/suggestion'], ['POST', '/alerts/1/suggestion'], ['GET', '/units/1/history'],
    ['POST', '/alerts/1/acknowledge'], ['DELETE', '/simulation'], ['DELETE', '/simulation/faults'], ['POST', '/limits'], ['POST', '/limits/original']]) {
    assert.equal((await call('', method, path)).status, 401, `${method} ${path}`)
  }
  assert.equal((await call('', 'POST', '/simulation/faults', { units: [1], fault: 'fan' })).status, 401)
  ok('nothing is readable or changeable without signing in')

  const page = await fetch(`${at}/units/9`)
  assert.match(await page.text(), /<div id="root">/)
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/)
  assert.match((await fetch(`${at}/sw.js`)).headers.get('content-type'), /javascript/)
  assert.match((await fetch(`${at}/manifest.webmanifest`)).headers.get('content-type'), /manifest\+json/)
  assert.doesNotMatch(await (await fetch(`${at}/..%2f..%2f.env`)).text(), /DB_PASSWORD/)
  ok('the app and its service worker are served')

  assert.equal((await call('', 'POST', '/session', { name: ' ', password })).status, 422)
  const guess = () => call('', 'POST', '/session', { name: 'x', password: 'wrong password' }, { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' })
  assert.equal((await guess()).status, 401)
  for (let i = 0; i < 5; i++) await guess()
  assert.equal((await guess()).status, 429)
  const [priya, marcus] = [await signIn('Priya'), await signIn('Marcus')]
  ok('the password is checked, and repeated guesses from one address are slowed down')

  assert.equal((await call(priya, 'POST', '/simulation/faults', { units: [24], fault: 'heat' })).status, 422)
  assert.equal((await call(priya, 'POST', '/simulation/faults', { units: [9], fault: 'heat' })).status, 204)
  const { alerts: [alert] } = await until(marcus, 'an alert', (f) => f.alerts.length)
  assert.deepEqual([alert.unit, alert.what, alert.ack], [9, 'temp', null])
  ok('a fault opens an alert on another person’s screen')

  const [first, second] = await Promise.all([marcus, priya].map((who) => call(who, 'POST', `/alerts/${alert.id}/acknowledge`).then((r) => r.json())))
  assert.deepEqual(first, second)
  const seen = await until(priya, 'the acknowledgement', (f) => f.alerts.find((a) => a.id === alert.id)?.ack)
  assert.equal(seen.alerts.find((a) => a.id === alert.id).ack.by, first.by)
  ok('the first acknowledgement wins and everyone sees it')

  const suggested = (state) => until(priya, `a suggestion that is ${state}`, (f) => f.suggestions[alert.id] === state)
  const failed = await suggested('failed')
  assert.deepEqual([failed.alerts[0].id, failed.alerts[0].ack.by], [alert.id, first.by])
  aiWorks = true
  assert.equal((await call(priya, 'POST', `/alerts/${alert.id}/suggestion`)).status, 204)
  await suggested('ready')
  const words = await (await call(marcus, 'GET', `/alerts/${alert.id}/suggestion`)).json()
  assert.deepEqual([words.causes, words.check_first], [text.causes, text.check_first]); assert.ok(words.read_from <= words.written_at)
  assert.equal((await call(priya, 'POST', '/alerts/1/suggestion')).status, 409)
  assert.ok(asked.length > 1)
  for (const { body, key } of asked) { assert.equal(key, 'smoke-test-key'); assert.match(body, /Rack B-03/); assert.doesNotMatch(body, /Priya|Marcus|smoke test password/) }
  ok('AI suggests a cause without names; when it fails, the alert still works and a retry is possible')

  assert.equal((await call(marcus, 'POST', '/push', { endpoint: 'https://localhost/x', keys: { p256dh: '', auth: '' } })).status, 422)
  await stop(); await boot({ ANTHROPIC_API_KEY: '' })
  assert.equal((await call(marcus, 'GET', '/session')).status, 200)
  const after = await until(marcus, 'the alert to close', (f) => !f.alerts.length)
  assert.equal(after.simulation, null)
  const kept = await (await call(marcus, 'GET', `/alerts/${alert.id}`)).json()
  assert.equal(kept.ack.by, first.by); assert.equal(kept.opened_at, alert.opened_at); assert.ok(kept.closed_at)
  assert.ok((await (await call(marcus, 'GET', '/units/9/history')).json()).length)
  ok('alerts, acknowledgements, sign-ins and readings survive a restart')

  const change = (units, limits) => call(priya, 'POST', '/limits', { units, limits })
  const refused = await change([2, 3], [[null, 20], [null, null], [null, null]])
  assert.equal(refused.status, 422)
  assert.match((await refused.json()).fields.temp1, /higher than the warning limit, 27 °C on Rack A-02/)
  assert.deepEqual((await until(marcus, 'the floor', () => true)).units[3].limits[0], [27, 32])
  assert.equal((await change([], [[1, 2], [1, 2], [2, 1]])).status, 422)
  assert.deepEqual((await (await change([2], [[20.25, null], [null, null], [null, null]])).json())[0][0], [20.25, 32])
  const strict = (await until(marcus, 'an alert from the new limit', (f) => f.alerts.length)).alerts[0]
  assert.deepEqual([strict.unit, strict.what, strict.limit], [2, 'temp', 20.25])
  assert.deepEqual((await until(marcus, 'the floor', () => true)).suggestions, {})
  assert.equal(await (await call(marcus, 'GET', `/alerts/${strict.id}/suggestion`)).json(), null)
  ok('without an AI key alerts still open, with no suggestion')
  await stop(); await boot()
  const same = await until(marcus, 'the floor after a restart', (f) => f.alerts.length)
  assert.equal(same.alerts[0].id, strict.id); assert.deepEqual(same.units[2].limits[0], [20.25, 32])
  assert.equal((await call(marcus, 'POST', '/limits/original', { units: [2] })).status, 200)
  const back = await until(priya, 'the alert to close', (f) => !f.alerts.length)
  assert.deepEqual([back.units[2].limits[0], back.units[2].own_limits], [[27, 32], false])
  assert.equal((await (await call(priya, 'GET', `/alerts/${strict.id}`)).json()).limit, 20.25)
  ok('limits are checked, applied to the next reading, kept over a restart, and can go back')

  assert.equal((await call(marcus, 'DELETE', '/simulation', undefined, { 'sec-fetch-site': 'same-site' })).status, 403)
  const feed = await fetch(`${at}/api/events`, { headers: { cookie: marcus }, signal: AbortSignal.timeout(5000) })
  assert.equal((await call(marcus, 'DELETE', '/session')).status, 204)
  await feed.text() // ends by itself, or the timeout fails this check
  assert.equal((await call(marcus, 'GET', '/session')).status, 401)
  await stop(); await boot({ SITE_PASSWORD_HASH: hash('another password') })
  assert.equal((await call(priya, 'GET', '/session')).status, 401)
  ok('signing out and changing the site password both end sessions')
} finally {
  ai.closeAllConnections(); ai.close()
  await stop()
  sql(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
}
