import test from 'node:test'
import assert from 'node:assert/strict'
import { stairProbe } from '../src/stairProbe.js'

const design = {
  x: 9, z: -12, base: .28, levels: 4, half: 1.75, run: 3.3, rise: 3.65, turn: 1.68,
  lamp: 4.14, drop: .278, topDrop: -1.517, halfX: .151, halfZ: .151, round: true,
  front: 1, back: 0,
}

test('左右跑、旋转楼栋、梯段与半层平台同用一个有界探针', () => {
  for (const sign of [-1, 1]) for (const angle of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
    const s = { ...design, angle, sign }
    const { uniforms, update } = stairProbe([s])
    const c = Math.cos(angle), a = Math.sin(angle)
    const strength = (x, z, foot = 2.1, flying = false) => {
      update({ x: s.x + c * x + a * z * sign, z: s.z - a * x + c * z * sign, foot, flying })
      return uniforms.shaftAnchor.value[3]
    }
    assert.equal(strength(-.81, 1.37), 1)
    assert.equal(strength(.81, 2.11), 1)
    assert.equal(strength(-1.65, 4.61), 1)
    assert.ok(strength(0, -2.7) < 1 && strength(0, -2.7) > 0)
    assert.equal(strength(0, -6), 0)
    assert.equal(strength(0, 7), 0)
    assert.equal(strength(0, 3, -1), 0)
    assert.equal(strength(0, 3, 13), 0)
    assert.equal(strength(0, 3, 2.1, true), 0)
    assert.equal(strength(0, 3), 1)
    const [r, t, v, levels] = uniforms.shaftRotation.value
    assert.ok(Math.abs(r - c) + Math.abs(t - a) < 1e-6)
    assert.equal(v, sign)
    assert.equal(levels, 3)
  }
})

test('只保留最近梯井的灯带、开口和坐标，退到户外后权重归零', () => {
  const west = { ...design, angle: 0, sign: 1 }
  const east = { ...west, x: 19, sign: -1, back: .72, halfX: .571, halfZ: .047, round: false }
  const { uniforms, update } = stairProbe([east, west])
  const anchor = uniforms.shaftAnchor.value
  update({ x: 9, z: -11, foot: .45 })
  assert.equal(anchor[0], 9)
  assert.equal(uniforms.shaftLamp.value[3], 0)
  assert.equal(uniforms.shaftSource.value[3], 1)
  update({ x: 19, z: -13, foot: 4.65 })
  assert.equal(anchor[0], 19)
  assert.ok(Math.abs(uniforms.shaftLamp.value[3] - .72) < 1e-5)
  assert.equal(uniforms.shaftSource.value[3], 0)
  update({ x: 0, z: 0, foot: 0 })
  assert.equal(anchor[3], 0)
  assert.throws(() => stairProbe([{ ...west, rise: 0 }]), /空间或灯位无效/)
})
