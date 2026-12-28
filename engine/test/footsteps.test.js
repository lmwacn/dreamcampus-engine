import test from 'node:test'
import assert from 'node:assert/strict'
import { createFootsteps } from '../src/environment.js'

test('鞋尖随转向，左右脚跨地砖，落点不依赖帧率', () => {
  function run(count) {
    const contacts = []
    const gait = createFootsteps((...p) => contacts.push(p))
    const p = { x: 0, y: 1.93, z: 4, foot: .28, eye: 1.65, yaw: Math.PI / 2, velocity: 0 }
    for (let i = 0; i <= count; i++) {
      p.x = i * 3 / count
      gait.update(p, 1 / count)
    }
    return contacts
  }
  const fast = run(120)
  assert.equal(fast.length, 4)
  run(12).forEach(([x, z, yaw, side, floor], i) => {
    assert.ok(Math.abs(x - fast[i][0]) < .0001 && Math.abs(x - (i + 1) * .701) < .0001)
    assert.equal(side, i % 2 ? 1 : -1)
    assert.equal(z, 4 + side * .094)
    assert.equal(yaw, Math.PI / 2 + side * .107)
    assert.equal(floor, .28)
  })
})

test('复位清除半步，跨点和飞行不产生鞋印', () => {
  let count = 0
  const gait = createFootsteps(() => count++)
  const p = { x: 0, y: 1.65, z: 4, foot: 0, eye: 1.65, yaw: 0, velocity: 0 }
  gait.update(p, 0)
  p.z -= .5
  gait.update(p, .15)
  gait.reset()
  p.z -= .5
  gait.update(p, .15)
  p.z = 18
  gait.update(p, .2)
  p.flying = true
  p.z++
  gait.update(p, .3)
  assert.equal(count, 0)
  assert.throws(() => gait.update(p, -1))
})
