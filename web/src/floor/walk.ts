// Where a person can stand on the 3D floor, in metres. No drawing here, so it can be tested.
export const laneZ = (lane: number) => (lane - 1.5) * 3.6
const LANES = [0, 1, 2, 3]

/** Walls, cabinets and tray posts stop a person. */
export function blocked(x: number, z: number) {
  if (Math.abs(x) > 4.42 || z < -6.72 || z > 7.92) return true
  const ax = Math.abs(x)
  return LANES.some((lane) => {
    const dz = z - laneZ(lane)
    return (ax < 2.85 && dz > -1.02 && dz < 1.4) || (ax < 3.42 && ax > 2.8 && dz > -1.04 && dz < -0.22)
  })
}

/** Just left of a unit, in the lane in front of it. */
export const ahead = (unit: number) => ({ x: ((unit % 6) - 2.5) * 0.85 - 0.75, z: laneZ(Math.floor(unit / 6)) + 2.4 })

/** The unit a person is looking at, or null. */
export function facingUnit({ x, z, yaw }: { x: number; z: number; yaw: number }) {
  const lane = LANES.find((l) => z - laneZ(l) > 0.9 && z - laneZ(l) < 2.85), c = Math.cos(yaw)
  if (lane === undefined || c < 0.2) return null
  const column = Math.round((x + (Math.sin(yaw) / c) * (z - laneZ(lane) - 0.74)) / 0.85 + 2.5)
  return column >= 0 && column < 6 ? lane * 6 + column : null
}
