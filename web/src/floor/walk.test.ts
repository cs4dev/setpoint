import { expect, test } from 'vitest'
import { ahead, blocked, facingUnit } from './walk'

test('walking up to a unit stands clear of the equipment and faces that unit', () => {
  for (let unit = 0; unit < 24; unit++) {
    const at = ahead(unit)
    expect(blocked(at.x, at.z)).toBe(false)
    expect(facingUnit({ ...at, yaw: 0.42 })).toBe(unit)
  }
})

test('walls and cabinets stop a person', () => {
  expect(blocked(0, 8)).toBe(true)
  expect(blocked(0, -5.4)).toBe(true)
  expect(facingUnit({ ...ahead(3), yaw: Math.PI })).toBe(null)
})
