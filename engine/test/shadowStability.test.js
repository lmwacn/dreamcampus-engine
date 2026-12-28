import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { createShadowStabilizer, fitShadowBias } from '../src/shadowStability.js'
import { createCampusCycle, createOutdoorLight } from '../src/campus.js'

function makeSun() {
  const sun = new T.DirectionalLight()
  sun.shadow.mapSize.set(4096, 2048)
  Object.assign(sun.shadow.camera, {
    left: -85, right: 85, top: 84, bottom: -84, near: 5, far: 240, zoom: 1.125,
  })
  sun.shadow.camera.updateProjectionMatrix()
  return sun
}

function sample(sun, point) {
  sun.updateMatrixWorld()
  sun.target.updateMatrixWorld()
  sun.shadow.updateMatrices(sun)
  const uv = point.clone().applyMatrix4(sun.shadow.matrix)
  return new T.Vector2(uv.x, uv.y).multiply(sun.shadow.mapSize)
}

function assertAligned(current, reference) {
  for (const key of ['x', 'y']) {
    const distance = current[key] - reference[key]
    assert.ok(Math.abs(distance - Math.round(distance)) < 1e-7, key + ' 轴移动了 ' + distance + ' 纹素')
  }
}

test('切换跟随中心只平移整数纹素，覆盖旋转、斜照、垂直日照和上下楼', () => {
  const p = new T.Vector3(17.13, 1.9, -18.3)
  for (const ray of [[37, 124, -69], [-97, 1, 57], [0, 102, 0], [.0001, 102, .0002]]) {
    const sun = makeSun()
    const stabilize = createShadowStabilizer(T, sun)
    const direction = new T.Vector3(...ray)
    sun.position.copy(direction)
    const reference = sample(sun, p)
    for (const [x, y, z] of [[24, 0, 0], [-24, 0, -24], [-24, 8.2, -24], [13.3, 2.6, 9.4], [0, 0, 0]]) {
      sun.target.position.set(x, y, z)
      sun.position.copy(sun.target.position).add(direction)
      const before = sun.position.clone()
      assert.equal(stabilize(), true)
      assert.equal(stabilize(), false)
      const camera = sun.shadow.camera
      assert.ok(Math.abs(camera.view.offsetX) <= .5 && Math.abs(camera.view.offsetY) <= .5)
      assert.deepEqual(sun.target.position.toArray(), [x, y, z])
      assert.deepEqual(sun.position, before)
      assertAligned(sample(sun, p), reference)
      camera.updateProjectionMatrix()
      assertAligned(sample(sun, p), reference)
    }
  }
})

test('日照方向渐变时不量化太阳运动，调整覆盖范围后重新跟随', () => {
  const sun = makeSun(), p = new T.Vector3(-6.2, 3.8, -12)
  const stabilize = createShadowStabilizer(T, sun)
  sun.target.position.set(-24, 0, 24)
  sun.position.set(40, 96, 21)
  stabilize()
  const initial = sample(sun, p)
  const offset = { ...sun.shadow.camera.view }
  sun.position.x += .036
  assert.equal(stabilize(), false)
  assert.deepEqual(sun.shadow.camera.view, offset)
  assert.ok(sample(sun, p).distanceTo(initial) > .01)
  const camera = sun.shadow.camera
  Object.assign(camera, { left: -33, right: 33, top: 33, bottom: -33, zoom: 1 })
  camera.updateProjectionMatrix()
  sun.shadow.mapSize.set(2048, 2048)
  const resized = sample(sun, p)
  const shift = new T.Vector3(9.5, 0, -7.2)
  sun.target.position.add(shift)
  sun.position.add(shift)
  stabilize()
  assertAligned(sample(sun, p), resized)
})

test('低分辨率阴影限制偏移米数，深度偏移随实际投影范围换算', () => {
  const { shadow } = makeSun()
  fitShadowBias(shadow, { normal: .8, depth: .5, limit: .055 })
  assert.equal(shadow.normalBias, .8 * .055)
  assert.equal(shadow.bias, -.5 * .055 / 235)
  shadow.mapSize.set(4096, 4096)
  shadow.camera.far = 505
  fitShadowBias(shadow)
  const texel = 170 / 4096 / 1.125
  assert.equal(shadow.normalBias, texel)
  assert.equal(shadow.bias, -.6 * texel / 500)
  assert.throws(() => createShadowStabilizer(T, new T.PointLight()), TypeError)
  assert.throws(() => fitShadowBias(shadow, { limit: 0 }), RangeError)
  assert.throws(() => fitShadowBias(shadow, { depth: NaN }), RangeError)
  shadow.mapSize.x = 0
  assert.throws(() => fitShadowBias(shadow), RangeError)
})

test('新校默认灯跟随手动设置的日照中心时自动保持纹素位置', () => {
  const { clock } = createCampusCycle({ latitude: 35.1, north: 33 })
  const texture = new T.DataTexture(new Uint8Array(32 * 16 * 4).fill(210), 32, 16)
  const rig = createOutdoorLight(T, new T.Scene(), clock, texture)
  const point = new T.Vector3(3, 0, 6)
  clock.set(10)
  rig.update(0, 'summer', { cloud: 0, rain: 0 })
  const reference = sample(rig.sun, point)
  rig.sun.target.position.set(6.2, 1.5, 8.37)
  rig.update(0, 'summer', { cloud: 0, rain: 0 })
  assertAligned(sample(rig.sun, point), reference)
  rig.dispose()
  texture.dispose()
})
