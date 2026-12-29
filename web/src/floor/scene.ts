// The 3D floor from the approved mockup. It only draws: React owns every word and button around it.
// Loaded on demand, because three.js and the pictures are much larger than the rest of the app.
import * as T from 'three'
import type { Status } from '../live'
import { LANES, unitName } from '../words'
import { ahead as rowOf, blocked, facingUnit, laneZ } from './walk'
import model from './model.json'

/** What the floor shows for one unit. `above` is how many °C it is over its usual temperature in a simulation. */
export type Look = { name: string; status: Status; words: string; above: number }
export type Scene = {
  show: (units: Look[], stale: boolean) => void
  select: (unit: number) => void
  standAt: (unit: number) => void
  enter: (lane: number) => void
  rise: () => void
  hold: (code: string) => void
  release: (code?: string) => void
  destroy: () => void
}
type Events = { onSelect: (unit: number) => void; onWalk: (walking: boolean) => void; onResize: (width: number) => void }

type Part = [mesh: number, finish: string, x: number, y: number, z: number, angle: number]
const { palette, meshes, assemblies, lamps } = model as unknown as {
  palette: Record<string, string>; meshes: [number[], number[]][]
  assemblies: Record<'deck' | 'cooler' | 'rack', Part[]>; lamps: [number, number, number][][]
}
const pictures = import.meta.glob<string>('./*.jpg', { eager: true, query: '?url', import: 'default' })
const COLOR: Record<Status, number> = { critical: 0xff585a, warning: 0xffbe46, normal: 0x75cf9a, none: 0x9ca8b0 }
const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v))
const ease = (t: number) => t * t * (3 - 2 * t)
const still = matchMedia('(prefers-reduced-motion: reduce)')

/** Throws when the device cannot show 3D. */
export function createScene(host: HTMLElement, first: number, on: Events): Scene {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'application')
  canvas.setAttribute('aria-label', '3D floor. Up arrow walks to the selected unit, then arrow keys move. Or use the unit buttons below.')
  host.append(canvas)

  const scene = new T.Scene(), camera = new T.PerspectiveCamera(58, 1, 0.025, 40)
  scene.background = new T.Color(0x162127)
  scene.add(new T.HemisphereLight(0xe3faff, 0x526575, 1.9))
  const sun = new T.DirectionalLight(0xffffff, 2.1)
  sun.position.set(-5, 12, 6)
  scene.add(sun)

  // ---- Building blocks ----
  const cube = new T.BoxGeometry(), paints = new Map<string, T.Material>()
  function paint(color: number, lit = true) {
    const key = `${color}:${lit}`
    let found = paints.get(key)
    if (!found) paints.set(key, found = lit ? new T.MeshStandardMaterial({ color }) : new T.MeshBasicMaterial({ color }))
    return found
  }
  function block(parent: T.Object3D, x: number, y: number, z: number, w: number, h: number, d: number, color: number, lit = true) {
    const mesh = new T.Mesh(cube, paint(color, lit))
    mesh.position.set(x, y, z); mesh.scale.set(w, h, d); parent.add(mesh)
    return mesh
  }
  function surface(parent: T.Object3D, material: T.Material, x: number, y: number, z: number, w: number, h: number, rx = 0, ry = 0) {
    const plane = new T.Mesh(new T.PlaneGeometry(w, h), material)
    plane.position.set(x, y, z); plane.rotation.set(rx, ry, 0); parent.add(plane)
    return plane
  }
  function drawn(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
    const sheet = document.createElement('canvas')
    sheet.width = width; sheet.height = height
    const ctx = sheet.getContext('2d')
    if (ctx) draw(ctx)
    const map = new T.CanvasTexture(sheet)
    map.colorSpace = T.SRGBColorSpace
    return map
  }
  // Light passes rendered in Blender. Live state is drawn on top, never baked in.
  const loader = new T.TextureLoader()
  const picture = Object.fromEntries(Object.entries(pictures).map(([path, url]) => {
    const id = path.slice(2, -4), map = loader.load(url, () => wake())
    map.colorSpace = T.SRGBColorSpace
    map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    if (id.startsWith('cooler')) map.repeat.y = 0.917
    const material = new T.MeshBasicMaterial({ map })
    if (id.includes('load')) material.color.setScalar(id === 'rearload' ? 1.12 : 1.45)
    return [id, material]
  }))
  const pic = (id: string) => picture[id] ?? paint(0x333333)
  // Perforated door in front of the equipment, so the view through it shifts while walking.
  const holes = drawn(64, 64, (ctx) => {
    ctx.fillStyle = '#262d32'; ctx.fillRect(0, 0, 64, 64); ctx.globalCompositeOperation = 'destination-out'
    for (const [x, y] of [[16, 16], [48, 16], [0, 48], [32, 48], [64, 48]] as const) { ctx.beginPath(); ctx.arc(x, y, 14.4, 0, 7); ctx.fill() }
  })
  holes.wrapS = holes.wrapT = T.RepeatWrapping
  holes.repeat.set(60, 148); holes.anisotropy = 8
  const doorMetal = new T.MeshStandardMaterial({ map: holes, transparent: true, depthWrite: false, roughness: 0.5, metalness: 0.2 })
  function plaque(parent: T.Object3D, name: string, x: number, y: number, z: number, w: number, h: number, angle = 0) {
    const map = drawn(512, 96, (ctx) => {
      ctx.fillStyle = '#17242c'; ctx.fillRect(0, 0, 512, 96)
      ctx.font = 'bold 62px Arial'; ctx.textAlign = 'center'; ctx.fillStyle = '#f3ffff'; ctx.fillText(name, 256, 70, 480)
    })
    map.anisotropy = 4
    surface(parent, new T.MeshBasicMaterial({ map }), x, y, z, w, h, 0, angle)
  }
  const bodies = new Map<string, T.BufferGeometry>(), bodyMaterial = new T.MeshStandardMaterial({ vertexColors: true })
  /** One mesh per kind and status, from the parts modelled in Blender (Z is up there). */
  function body(kind: keyof typeof assemblies, status: Status) {
    const key = kind + status
    let geometry = bodies.get(key)
    if (geometry) return geometry
    const positions: number[] = [], tint: number[] = [], rgb = new T.Color()
    for (const [id, finish, x, y, z, angle] of assemblies[kind]) {
      const [vertices, indices] = meshes[id] ?? [[], []], c = Math.cos(angle), s = Math.sin(angle)
      rgb.set(finish === 'status' ? COLOR[status] : `#${palette[finish]}`)
      for (const index of indices) {
        const [a = 0, b = 0, up = 0] = vertices.slice(index * 3, index * 3 + 3)
        positions.push(x + c * a - s * b, z + up, -y - s * a - c * b)
        tint.push(rgb.r, rgb.g, rgb.b)
      }
    }
    geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('color', new T.Float32BufferAttribute(tint, 3))
    geometry.computeVertexNormals()
    bodies.set(key, geometry)
    return geometry
  }

  // ---- The room and its four lanes ----
  surface(scene, pic('deck'), 0, 0.004, 0.6, 9.6, 15.3, -Math.PI / 2)
  surface(scene, pic('ceiling'), 0, 3.24, 0.6, 9.6, 15.3, Math.PI / 2)
  surface(scene, pic('wall'), 0, 1.625, -7.04, 9.6, 3.25)
  surface(scene, pic('wall'), 0, 1.625, 8.24, 9.6, 3.25, 0, Math.PI)
  surface(scene, pic('door'), 4.77, 1.625, 0.6, 15.3, 3.25, 0, -Math.PI / 2)
  surface(scene, pic('left'), -4.77, 1.625, 0.6, 15.3, 3.25, 0, Math.PI / 2)
  const pipe = new T.CylinderGeometry(0.042, 0.042, 9.5, 20), metal = new T.MeshStandardMaterial({ color: 0x899ca6, roughness: 0.36 })
  const overhead: T.Group[] = []
  const rooms = LANES.map((lane, l) => {
    const room = new T.Group(), above = new T.Group()
    room.position.z = laneZ(l); scene.add(room); overhead.push(above)
    room.add(new T.Mesh(body('deck', 'normal'), bodyMaterial), above)
    for (const side of [-1, 1]) {
      plaque(room, `LANE ${lane}`, side * 4.74, 2.48, 1.59, 1.39, 0.39, (-side * Math.PI) / 2)
      plaque(room, `LANE ${lane}`, side * 2.565, 1.62, 0.03, 0.92, 0.19, (side * Math.PI) / 2)
    }
    for (const x of [-3, -1, 1, 3]) {
      for (const row of [-0.96, 1.62]) {
        block(above, x, 3.17, row, 1.86, 0.108, 0.24, 0x738892)
        block(above, x, 3.11, row, 1.8, 0.019, 0.205, 0xf6ffff, false)
      }
      for (const dz of [-0.82, -0.34]) block(above, x, 2.81, dz, 0.014, 0.86, 0.014, 0x607783)
      block(room, x, 2.37, -0.58, 0.056, 0.052, 0.62, 0x71818a)
    }
    for (const dz of [0.41, 0.55, 0.69]) {
      const conduit = new T.Mesh(pipe, metal)
      conduit.rotation.z = Math.PI / 2; conduit.position.set(0, 2.93, dz); above.add(conduit)
      for (let x = -4; x <= 4; x++) block(above, x, 2.93, dz, 0.046, 0.095, 0.095, 0x455462)
    }
    for (const x of [-2.55, -1.53, -0.51, 0.51, 1.53]) {
      [0x255e9a, 0x12171d, 0x17568d, 0xb4672b].forEach((color, j) => {
        const z = -0.29 - j * 0.023
        const path = new T.CatmullRomCurve3([[0.13, 2.05, z], [0.13, 2.27, z], [0.22, 2.43, z - 0.03], [0.49, 2.49, z - 0.17]]
          .map(([dx = 0, y = 0, dz = 0]) => new T.Vector3(x + dx, y, dz)))
        room.add(new T.Mesh(new T.TubeGeometry(path, 12, 0.01, 6), paint(color)))
      })
    }
    return room
  })

  // ---- The 24 units ----
  /** Units that need attention carry their status in words, readable from across the floor. */
  function flag(parent: T.Object3D, name: string, status: Status, words: string) {
    const map = drawn(512, 150, (ctx) => {
      const tint = `#${COLOR[status].toString(16)}`
      ctx.fillStyle = '#10191d'; ctx.strokeStyle = tint; ctx.lineWidth = 10
      ctx.beginPath(); ctx.roundRect(6, 6, 500, 138, 24); ctx.fill(); ctx.stroke()
      ctx.textAlign = 'center'; ctx.font = 'bold 56px Arial'; ctx.fillStyle = '#fff'; ctx.fillText(name, 256, 66)
      ctx.font = 'bold 48px Arial'; ctx.fillStyle = tint; ctx.fillText(words, 256, 122)
    })
    const tag = new T.Sprite(new T.SpriteMaterial({ map }))
    tag.position.set(0, 2.36, 0.78); parent.add(tag)
    return tag
  }
  // Heat: a glow on the roof, front and floor of a cabinet, stronger the further it is above its usual temperature.
  const glow = drawn(128, 128, (ctx) => {
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
    g.addColorStop(0, '#fff'); g.addColorStop(0.45, '#ffffffb0'); g.addColorStop(1, '#fff0'); ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128)
  })
  const warmTone = new T.Color(0xffc043), hotTone = new T.Color(0xff3b30)
  const edges = new T.EdgesGeometry(new T.BoxGeometry(0.837, 2.052, 1.36)), edge = new T.LineBasicMaterial({ color: 0x9ef3e7 })
  type Lamp = { x: number; y: number; z: number; tone: number; unit: number }
  const lights: Lamp[] = []
  const units = Array.from({ length: 24 }, (_, i) => {
    const n = i % 6, lane = Math.floor(i / 6), cool = n === 0 || n === 5, group = new T.Group()
    group.position.set((n - 2.5) * 0.85, 0, 0); rooms[lane]?.add(group)
    const cabinet = new T.Mesh(body(cool ? 'cooler' : 'rack', 'none'), bodyMaterial)
    group.add(cabinet)
    if (cool) {
      surface(group, pic('cooler'), 0, 1.007, 0.705, 0.81, 1.858)
      surface(group, pic('coolerback'), 0, 1.007, -0.628, 0.81, 1.858, 0, Math.PI)
    } else {
      surface(group, pic(`load${n}`), 0, 1.0225, 0.505, 0.766, 1.83)
      surface(group, pic('rearload'), 0, 1.0225, -0.505, 0.766, 1.83, 0, Math.PI)
      surface(group, doorMetal, 0, 1.03, 0.64, 0.722, 1.776)
      surface(group, doorMetal, 0, 1.03, -0.64, 0.722, 1.776, 0, Math.PI)
      for (const [x, y, tone] of lamps[n - 1] ?? []) lights.push({ x: group.position.x + x, y, z: laneZ(lane) + 0.509, tone, unit: i })
    }
    const plate = unitName(i).toUpperCase()
    plaque(group, plate, 0, 2.022, -0.646, 0.7, 0.118, Math.PI)
    plaque(group, plate, 0, 2.022, 0.658, 0.786, 0.132)
    const strips = [block(group, 0, 1.947, -0.66, 0.735, 0.022, 0.012, COLOR.none, false), block(group, 0, 1.947, 0.699, 0.735, 0.025, 0.014, COLOR.none, false)]
    const soft = new T.MeshBasicMaterial({ map: glow, transparent: true, depthWrite: false }), flat = new T.MeshBasicMaterial({ transparent: true, depthWrite: false })
    const heat = [surface(group, flat, 0, 2.125, 0.02, 0.8, 1.2, -Math.PI / 2), surface(group, flat, 0, 1.03, 0.712, 0.8, 1.9),
      surface(group, soft, 0, 0.02, 1.35, 1.9, 2.6, -Math.PI / 2)]
    for (const m of heat) { m.renderOrder = 3; m.visible = false }
    const rim = new T.LineSegments(edges, edge)
    rim.position.set(0, 1.085, 0.055); group.add(rim)
    const base = block(group, 0, 0.032, 0, 0.844, 0.06, 1.48, 0x0c1519)
    return { group, cabinet, cool, strips, soft, flat, heat, rim, base, warmth: 0, live: false, seen: '', name: '', tag: null as T.Sprite | null }
  })
  // Activity lights stay dark when readings are old or missing, so nothing silent looks live.
  const lit = new T.InstancedMesh(new T.PlaneGeometry(0.0068, 0.0058), new T.MeshBasicMaterial({ transparent: true }), lights.length)
  const green = new T.Color(0x5dffa0), amber = new T.Color(0xffb347), dark = new T.Color(0x10261c), spot = new T.Matrix4()
  const toneOf = (l: Lamp) => (l.tone ? amber : green)
  lights.forEach((l, i) => { lit.setMatrixAt(i, spot.makeTranslation(l.x, l.y, l.z)); lit.setColorAt(i, dark) })
  lit.frustumCulled = false; lit.renderOrder = 2; scene.add(lit)
  const refreshLights = () => { if (lit.instanceColor) lit.instanceColor.needsUpdate = true }
  const beat = setInterval(() => {
    if (!walking || still.matches || document.hidden || !canvas.clientWidth || !units.some((u) => u.live)) return
    lights.forEach((l, i) => { if (units[l.unit]?.live && Math.random() < 0.16) lit.setColorAt(i, Math.random() < 0.62 ? toneOf(l) : dark) })
    refreshLights(); wake()
  }, 150)

  // ---- Camera ----
  let selected = first, walking = false, turned = false, spin = 0.92, tilt = 0.6
  // 0 is above the floor, 1 is standing in it; between the two the camera is flying.
  let fly = 0, bob = 0, stride = 0, last = 0, frame = 0, crowded = false
  type Feet = { x: number; z: number; yaw: number; pitch: number }
  const feet: Feet = { x: 0, z: 0, yaw: 0, pitch: 0 }, held = new Set<string>()
  let glide: { from: Feet; to: Feet; t: number } | null = null
  const size = new T.Vector2()

  function placeTags(inside: boolean) {
    const tags = units.flatMap((u) => (u.tag ? [{ tag: u.tag, group: u.group }] : []))
    crowded = tags.length > 4
    // Tags further from the viewer sit higher, so they never cover each other.
    const far = [...tags].sort((a, b) => (b.group.position.x - a.group.position.x) * Math.sign(spin || 1))
    for (const t of tags) {
      const rank = far.filter((o) => o.group.parent === t.group.parent).indexOf(t), k = inside ? 0.62 : crowded ? 1.45 : 2.1
      t.tag.material.depthTest = inside; t.tag.renderOrder = inside ? 0 : 9
      t.tag.scale.set(k, (k * 150) / 512, 1)
      t.tag.position.y = inside ? 2.3 : crowded ? 2.6 + rank * 0.46 : 2.75 + rank * 0.72
    }
  }
  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    renderer.getSize(size)
    if (size.x !== w || size.y !== h) renderer.setSize(w, h, false)
    const e = ease(fly), inside = fly > 0.72
    for (const o of overhead) o.visible = inside
    for (const u of units) u.flat.opacity = u.warmth * (inside ? 0.2 : 0.5)
    placeTags(inside)
    camera.aspect = w / h
    // Cutaway from above the lanes, far enough back to fit the whole room.
    camera.fov = 28; camera.near = 0.5
    // On a tall screen, look along the lanes from higher up so the floor fills the height. A drag keeps the chosen angle.
    if (!turned) { const tall = clamp((1.25 - camera.aspect) / 0.6, 0, 1); spin = 0.92 - 0.64 * tall; tilt = 0.6 + 0.35 * tall }
    const sx = Math.sin(spin), cx = Math.cos(spin), sy = Math.sin(tilt), cy = Math.cos(tilt), v = Math.tan((camera.fov * Math.PI) / 360) * 0.97
    let d = 0
    for (const x of [-4.8, 4.8]) for (const y of [-0.6, 2]) for (const z of [-7.65, 7.65]) {
      const toward = x * sx * cy + y * sy + z * cx * cy
      d = Math.max(d, Math.abs(x * cx - z * sx) / (v * camera.aspect) + toward, Math.abs(y * cy - x * sx * sy - z * cx * sy) / v + toward)
    }
    camera.position.set(d * sx * cy, 0.6 + d * sy, 0.6 + d * cx * cy); camera.far = d + 30; camera.lookAt(0, 0.6, 0.6)
    if (fly > 0) {
      // Turn towards the destination first, then close in on it, so it stays in view all the way.
      const reach = 2.2, cp = Math.cos(feet.pitch), eye = new T.Vector3(feet.x, 1.65 + bob, feet.z)
      const look = new T.Vector3(feet.x + Math.sin(feet.yaw) * cp * reach, eye.y + Math.sin(feet.pitch) * reach, feet.z - Math.cos(feet.yaw) * cp * reach)
      camera.position.lerp(eye, e)
      if (fly === 1) camera.rotation.set(feet.pitch, -feet.yaw, 0, 'YXZ')
      else camera.lookAt(new T.Vector3(0, 0.6, 0.6).lerp(look, 1 - (1 - fly) ** 3))
      camera.fov = 28 + 32 * e; camera.near = 0.05
      if (fly === 1) camera.far = 40
    }
    camera.updateProjectionMatrix()
    renderer.render(scene, camera)
  }

  // ---- Moving ----
  function wake() {
    if (!frame) frame = requestAnimationFrame((now) => { if (now - last > 200) last = now - 16; tick(now) })
  }
  function step(forward: number, side: number) {
    const s = Math.sin(feet.yaw), c = Math.cos(feet.yaw), dx = s * forward + c * side, dz = -c * forward + s * side
    let moved = false
    if (dx && !blocked(feet.x + dx, feet.z)) { feet.x += dx; moved = true }
    if (dz && !blocked(feet.x, feet.z + dz)) { feet.z += dz; moved = true }
    return moved
  }
  function tick(now: number) {
    frame = 0
    if (!canvas.clientWidth) { held.clear(); glide = null; return }
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    const down = (...codes: string[]) => (codes.some((c) => held.has(c)) ? 1 : 0)
    fly = still.matches ? Number(walking) : clamp(fly + ((walking ? 1 : -1) * dt) / 0.95, 0, 1)
    if (!walking) {
      const turn = down('ArrowRight', 'KeyD') - down('ArrowLeft', 'KeyA')
      if (turn) { turned = true; spin = clamp(spin + turn * 1.1 * dt, -1.2, 1.2) }
    } else if (fly === 1 && glide) {
      glide.t = Math.min(1, glide.t + dt / 0.6)
      for (const k of ['x', 'z', 'yaw', 'pitch'] as const) feet[k] = glide.from[k] + (glide.to[k] - glide.from[k]) * ease(glide.t)
      if (glide.t === 1) glide = null
    } else if (fly === 1) {
      const speed = (held.has('Shift') ? 6 : 3.2) * dt, forward = down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown'), side = down('KeyD') - down('KeyA')
      const turn = down('ArrowRight') - down('ArrowLeft'), n = Math.hypot(forward, side) || 1
      feet.yaw += turn * 2.2 * dt
      if ((forward || side) && step((forward * speed) / n, (side * speed) / n) && !still.matches) { stride += speed; bob = Math.sin(stride * 4.6) * 0.012 }
      look()
    }
    draw()
    if (glide || fly !== Number(walking) || [...held].some((k) => k !== 'Shift')) wake()
  }
  /** The readings follow whichever cabinet the person is facing. */
  function look() {
    const unit = facingUnit(feet)
    if (unit !== null && unit !== selected) select(unit)
  }
  function walk(to: boolean) {
    if (walking !== to) { walking = to; on.onWalk(to) }
  }
  function place(to: Feet, smooth = false) {
    if (smooth && !still.matches && fly === 1) {
      const turn = Math.atan2(Math.sin(to.yaw - feet.yaw), Math.cos(to.yaw - feet.yaw))
      glide = { from: { ...feet }, to: { ...to, yaw: feet.yaw + turn }, t: 0 }
    } else { glide = null; Object.assign(feet, to) }
    wake()
  }
  function select(unit: number) {
    selected = unit
    units.forEach((u, i) => { u.rim.visible = i === unit; u.base.material = paint(i === unit ? 0x99eee8 : 0x0c1519, false) })
    on.onSelect(unit); wake()
  }
  function standAt(unit: number) {
    if (unit !== selected) select(unit)
    walk(true)
    const { x, z } = rowOf(unit), dz = feet.z - laneZ(Math.floor(unit / 6))
    place({ x, z, yaw: 0.42, pitch: -0.12 }, dz > 1.4 && dz < 2.85)
  }
  function rise() { walk(false); glide = null; held.clear(); wake() }

  // ---- Pointer ----
  const fingers = new Map<number, { x: number; y: number }>()
  let pinch = 0
  const spread = () => { const [a, b] = [...fingers.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0 }
  let drag: { x: number; y: number; px: number; py: number } | null = null
  canvas.onpointerdown = (e) => {
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (fingers.size > 1) { drag = null; pinch = spread(); return }
    drag = { x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY }
    glide = null; canvas.setPointerCapture(e.pointerId); canvas.focus({ preventScroll: true })
  }
  canvas.onpointermove = (e) => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinch) {
      const now = spread()
      if (now > pinch * 1.2) { pinch = 0; if (!walking) standAt(selected) } else if (now && now < pinch / 1.2) { pinch = 0; if (walking) rise() }
      return
    }
    if (!drag) return
    const dx = e.clientX - drag.px, dy = e.clientY - drag.py
    drag.px = e.clientX; drag.py = e.clientY
    if (walking) { feet.yaw -= dx * 0.004; feet.pitch = clamp(feet.pitch + dy * 0.003, -0.8, 0.8) }
    else if (dx || dy) { turned = true; spin = clamp(spin - dx * 0.006, -1.2, 1.2); tilt = clamp(tilt + dy * 0.004, 0.38, 1.25) }
    wake()
  }
  const lift = (e: PointerEvent) => { fingers.delete(e.pointerId); pinch = 0 }
  canvas.onpointercancel = (e) => { lift(e); drag = null }
  canvas.onpointerup = (e) => {
    lift(e)
    const click = drag && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5
    drag = null
    if (!click) return
    const r = canvas.getBoundingClientRect(), ray = new T.Raycaster()
    ray.setFromCamera(new T.Vector2((2 * (e.clientX - r.left)) / r.width - 1, 1 - (2 * (e.clientY - r.top)) / r.height), camera)
    const hit = ray.intersectObjects(units.map((u) => u.cabinet))[0]
    if (hit) return standAt(units.findIndex((u) => u.cabinet === hit.object))
    if (walking) return
    // An empty spot on the floor: stand there, facing the racks.
    const spot = ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 1, 0), 0), new T.Vector3())
    if (spot && !blocked(spot.x, spot.z)) { walk(true); place({ x: spot.x, z: spot.z, yaw: 0, pitch: -0.05 }); look() }
  }
  // Pinch zooms anywhere; a plain wheel only in full screen, where there is no page to scroll.
  canvas.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !host.closest('.full')) return
    e.preventDefault()
    if (fly !== Number(walking) || Math.abs(e.deltaY) < 2) return
    if (e.deltaY < 0 && !walking) standAt(selected)
    else if (e.deltaY > 0 && walking) rise()
  }, { passive: false })
  canvas.addEventListener('webglcontextrestored', wake)
  const observer = new ResizeObserver(() => { on.onResize(canvas.clientWidth); draw() })
  observer.observe(canvas)
  select(first)

  return {
    show(looks, stale) {
      let relight = false
      looks.forEach((look, i) => {
        const u = units[i]
        if (!u) return
        const status = stale ? 'none' : look.status, seen = `${status}|${stale}|${look.words}`, live = status !== 'none'
        u.warmth = live ? clamp(look.above / 10, 0, 1) || 0 : 0
        for (const m of u.heat) m.visible = u.warmth > 0.03
        u.soft.opacity = Math.min(0.8, u.warmth * 1.1)
        u.soft.color.lerpColors(warmTone, hotTone, u.warmth); u.flat.color.copy(u.soft.color)
        if (seen === u.seen) return
        u.seen = seen
        u.cabinet.geometry = body(u.cool ? 'cooler' : 'rack', status)
        for (const strip of u.strips) strip.material = paint(COLOR[status], false)
        if (u.tag) { u.group.remove(u.tag); u.tag.material.map?.dispose(); u.tag.material.dispose(); u.tag = null }
        if (!stale && status !== 'normal') u.tag = flag(u.group, look.name, status, look.words)
        if (live !== u.live) {
          u.live = live; relight = true
          lights.forEach((l, n) => { if (l.unit === i) lit.setColorAt(n, live && n % 3 ? toneOf(l) : dark) })
        }
      })
      if (relight) refreshLights()
      wake()
    },
    select, standAt, rise,
    enter(lane) {
      if (Math.floor(selected / 6) !== lane) select(lane * 6 + (selected % 6))
      walk(true)
      place({ x: -3.75, z: laneZ(lane) + 1.95, yaw: 1.27, pitch: -0.05 })
    },
    hold(code) {
      if (code !== 'Shift') {
        glide = null
        if (!walking && (code === 'KeyW' || code === 'ArrowUp')) return standAt(selected)
      }
      held.add(code); wake()
    },
    release(code) { if (code) held.delete(code); else held.clear() },
    destroy() {
      clearInterval(beat); cancelAnimationFrame(frame); observer.disconnect()
      frame = -1 // A picture that finishes loading now must not start another frame.
      scene.traverse((o) => {
        if (!(o instanceof T.Mesh || o instanceof T.LineSegments || o instanceof T.Sprite)) return
        o.geometry.dispose()
        for (const m of [o.material].flat() as (T.Material & { map?: T.Texture | null })[]) { m.map?.dispose(); m.dispose() }
      })
      for (const g of bodies.values()) g.dispose()
      lit.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove()
    },
  }
}
