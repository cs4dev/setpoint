import { type KeyboardEvent, type ReactNode, type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Scene } from './floor/scene'
import { type Simulation, type Unit, useLive } from './live'
import { Link, LostBar, State, WORD } from './parts'
import { clock, counts, LANES, laneOf, show, simulatedTime, unitName } from './words'

/** Every unit where it stands: cooling unit, four racks, cooling unit. */
export function Lanes({ units, stale }: { units: Unit[]; stale: boolean }) {
  const { me } = useLive()
  return LANES.map((lane, l) => {
    const row = units.slice(l * 6, l * 6 + 6)
    return <div className={stale ? 'lane stale' : 'lane'} key={lane}><h2>Lane {lane}<span>{stale ? 'Last known readings' : counts(row).map((c) => `${c.n} ${c.status === 'none' ? 'no data' : c.status}`).join(' · ')}</span></h2>
      <div className="row">{row.map((u, i) => <Link key={u.name} to={`/units/${l * 6 + i}`} className={`u ${stale ? 'none' : u.status}${i % 5 ? '' : ' cool'}`}>
        <b>{u.name}</b>
        {u.readings ? <><span className={u.over[0] ? 'big over' : 'big'}>{show('temp', u.readings[0])}</span>
          <small className={u.over[1] ? 'num over' : 'num'}>{show('power', u.readings[1])}</small><small className={u.over[2] ? 'num over' : 'num'}>{show('fan', u.readings[2])}</small></>
          : <><span className="big">—</span><small>Last seen<br />{clock(u.last_seen, me.timezone, true)}</small></>}
        <State is={stale ? 'none' : u.status}>{stale && u.readings ? 'Old reading' : WORD[u.status]}</State></Link>)}</div></div>
  })
}

const ICON = {
  'Zoom in': <><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14M7 5v4M5 7h4" /></>,
  'Zoom out': <><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14M5 7h4" /></>,
  'Full screen': <path d="M6 2H2v4M10 2h4v4M6 14H2v-4M10 14h4v-4" />,
  'Exit full screen': <path d="M2 6h4V2M14 6h-4V2M2 10h4v4M14 10h-4v4" />,
} satisfies Record<string, ReactNode>
function Tool({ name, k, className, onClick }: { name: keyof typeof ICON; k: string; className: string; onClick: () => void }) {
  return <button className={className} aria-keyshortcuts={k} onClick={onClick}><svg viewBox="0 0 16 16" aria-hidden="true">{ICON[name]}</svg>{name}<kbd aria-hidden="true">{k}</kbd></button>
}

const MOVES = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
const PADS = [['ArrowUp', 'Walk forward', '↑'], ['ArrowLeft', 'Turn left', '←'], ['ArrowDown', 'Walk back', '↓'], ['ArrowRight', 'Turn right', '→']] as const

/** Moves the 3D view to a unit. False when the 3D floor is not showing. */
export type FloorView = { go: (unit: number) => boolean }

/** The 3D floor, with "All readings" beside it. A device that cannot show 3D gets "All readings" only. */
export function FloorPlan({ units, stale, simulation, start, ref }: {
  units: Unit[]; stale: boolean; simulation: Simulation | null; start: number; ref?: Ref<FloorView>
}) {
  const { me, reconnect } = useLive()
  const panel = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null)
  const [scene, setScene] = useState<Scene | null>(null)
  const [failed, setFailed] = useState(false)
  const [cards, setCards] = useState(false)
  const [selected, setSelected] = useState(start)
  const [walking, setWalking] = useState(false)
  const [full, setFullState] = useState(false)
  const [compact, setCompact] = useState(false)
  const chosen = useRef(start)
  const focus = () => host.current?.querySelector('canvas')?.focus({ preventScroll: true })
  const choose = (unit: number) => { chosen.current = unit; setSelected(unit) }

  useEffect(() => {
    let gone = false, made: Scene | undefined
    import('./floor/scene').then(({ createScene }) => {
      if (gone || !host.current) return
      made = createScene(host.current, chosen.current, { onSelect: choose, onWalk: setWalking, onResize: (w) => { if (w) setCompact(w < 690) } })
      setScene(made)
    }).catch(() => { if (!gone) setFailed(true) })
    return () => { gone = true; made?.destroy(); setScene(null) }
  }, [])

  useEffect(() => {
    scene?.show(units.map((u) => ({
      name: u.name, status: u.status, words: WORD[u.status], above: simulation && u.readings ? u.readings[0] - u.usual_temp : 0,
    })), stale)
  }, [scene, units, stale, simulation])

  // Fills the window even where the browser refuses real full screen.
  function setFull(on: boolean) {
    setFullState(on)
    if (on) void panel.current?.requestFullscreen?.().catch(() => {})
    else if (document.fullscreenElement) void document.exitFullscreen()
  }
  const zoom = () => { if (walking) scene?.rise(); else scene?.standAt(selected); focus() }
  const toggleFull = () => { setFull(!full); focus() }
  useEffect(() => {
    if (cards) return
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'Escape') {
        if (full) setFull(false)
        else if (walking && panel.current?.contains(document.activeElement)) scene?.rise()
        return
      }
      if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]')) return
      const act = { z: zoom, f: toggleFull }[e.key.toLowerCase()]
      if (act) { e.preventDefault(); act() }
    }
    const left = () => { if (!document.fullscreenElement) setFullState(false) }
    const blur = () => scene?.release()
    document.addEventListener('keydown', key); document.addEventListener('fullscreenchange', left); window.addEventListener('blur', blur)
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('fullscreenchange', left); window.removeEventListener('blur', blur) }
  })
  useImperativeHandle(ref, () => ({
    go(unit) {
      if (!scene) return false
      setCards(false); scene.standAt(unit); focus()
      host.current?.scrollIntoView({ block: 'nearest' })
      return true
    },
  }))

  if (failed) return <div><Lanes units={units} stale={stale} /></div>
  const move = (e: KeyboardEvent) => {
    if (!scene || cards) return
    if (e.key === 'Shift') return scene.hold('Shift')
    if (e.ctrlKey || e.metaKey || e.altKey || !MOVES.includes(e.code)) return
    e.preventDefault()
    if (!e.repeat || walking) scene.hold(e.code)
  }
  const u = units[selected], unwell = units.filter((x) => x.status !== 'normal')
  const pin = (x: Unit) => stale ? 'Old' : !x.readings ? 'No data' : x.status === 'normal' ? show('temp', x.readings[0])
    : WORD[x.status] + (x.over[0] ? ` ${x.readings[0].toFixed(1)}°` : '')
  const name = ['twin', cards && 'cards', full && 'full', walking && 'walk', simulation && 'simulated'].filter(Boolean).join(' ')
  return <div data-plan className={cards ? undefined : 'model'}>
    <div ref={panel} className={name} onKeyDown={move} onKeyUp={(e) => scene?.release(e.key === 'Shift' ? 'Shift' : e.code)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) scene?.release() }}>
      <div className="twin-tools"><Tool className="view" k="Z" name={walking ? 'Zoom out' : 'Zoom in'} onClick={zoom} />
        <button className="toggle" onClick={() => { scene?.release(); setCards(!cards) }}>{cards ? 'Floor view' : 'All readings'}</button>
        <Tool className="expand" k="F" name={full ? 'Exit full screen' : 'Full screen'} onClick={toggleFull} /></div>
      {full && stale && <div className="full-lost"><LostBar /><button className="btn ghost" onClick={reconnect}>Reconnect now</button></div>}
      <div className={compact ? 'stage compact' : 'stage'}>
        <div className="scene"><div ref={host} />
          <span className="hint" role={scene ? undefined : 'status'}>{!scene ? 'Loading the 3D floor.' : walking ? 'W A S D or arrow keys to walk · Shift to hurry · Drag to look · Click a rack to go to it' : 'Click a rack to walk up to it · Drag to turn'}</span>
          {simulation && stale && <span className="badge">Simulated</span>}
          {simulation && !stale && <><span className="badge">Simulated · {clock(simulatedTime(simulation), me.timezone, true)} · {counts(unwell).map((c) => `${c.n} ${c.status === 'none' ? 'no data' : c.status}`).join(' · ') || 'All within limits'}{simulation.paused && ' · Paused'}</span>
            <div className="heat">Warmer than normal<i /><span><span>0</span><span>+10 °C</span></span></div></>}
          <div className="pad">{PADS.map(([code, label, face]) => <button key={code} value={code} aria-label={label}
            onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); scene?.hold(code) }}
            onPointerUp={() => scene?.release(code)} onPointerCancel={() => scene?.release(code)}
            onClick={(e) => { if (e.detail === 0) { scene?.hold(code); setTimeout(() => scene?.release(code), 300) } }}>{face}</button>)}</div></div>
        {LANES.map((lane, l) => [
          <button key={lane} className={laneOf(selected) === lane ? 'lane-marker active' : 'lane-marker'} title={`Walk into lane ${lane}`} onClick={() => { scene?.enter(l); focus() }}>LANE {lane}</button>,
          ...units.slice(l * 6, l * 6 + 6).map((x, n) => <button key={x.name} className={`pin ${stale ? 'none' : x.status}`} aria-pressed={selected === l * 6 + n}
            onClick={() => { if (!scene) choose(l * 6 + n); else if (walking) scene.standAt(l * 6 + n); else scene.select(l * 6 + n) }}>{x.name}<span>{pin(x)}</span></button>),
        ])}
      </div>
      {u && <div className="inspection"><b>Lane {laneOf(selected)} · {unitName(selected)}</b>
        <State is={stale ? 'none' : u.status}>{stale && u.readings ? 'Old reading' : WORD[u.status]}</State>
        {u.readings ? <><span>{show('temp', u.readings[0])}</span><span>{show('power', u.readings[1])}</span><span>{show('fan', u.readings[2])}</span></>
          : <span>Last seen {clock(u.last_seen, me.timezone, true)}</span>}
        <OpenUnit unit={selected} stale={stale} /></div>}
    </div>
    {cards && <Lanes units={units} stale={stale} />}
  </div>
}

function OpenUnit({ unit, stale }: { unit: number; stale: boolean }) {
  const { floor } = useLive(), alerted = !stale && floor.alerts.some((a) => a.unit === unit)
  return <Link className={alerted ? 'btn' : 'btn ghost'} to={`/units/${unit}`}>{alerted ? 'Open alert' : 'Open unit'}</Link>
}
