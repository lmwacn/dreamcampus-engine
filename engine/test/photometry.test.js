import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { cameraCut, createPhotometry } from '../src/photometry.js'

function createView(displayEncoded = false) {
  const lens = new T.PerspectiveCamera(56, 1.72, .075, 800)
  lens.position.set(40, 1.68, -12)
  lens.updateMatrixWorld()
  const source = new T.WebGLRenderTarget(640, 360, { depthTexture: new T.DepthTexture(640, 360) })
  const calls = []
  const renderer = {
    domElement: { dataset: {} },
    setRenderTarget(target) { this.target = target },
    render(mesh) {
      const { uniforms, defines } = mesh.material
      const values = Object.fromEntries(Object.entries(uniforms).map(([k, u]) => [k, u.value]))
      calls.push({ ...values, target: this.target, defines })
      for (const v of Object.values(values)) {
        if (v?.isTexture) assert.notEqual(v, this.target?.texture, '不能同时读写一个附件')
      }
    },
  }
  const response = createPhotometry(T, renderer, false, displayEncoded)
  const defaults = { key: 'east', hour: 11.5, day: .9, grey: -2.9 }
  function draw(now, options = {}) {
    lens.updateMatrixWorld()
    calls.length = 0
    response.begin(lens, source, { now, ...defaults, ...options })
    response.present(response.frame, !options.instant)
    assert.equal(renderer.target, null)
    const [meter, resolve] = calls
    assert.equal(meter.target.texture, response.uniforms.campusMeter.value)
    assert.equal(calls.at(-1).result, options.instant ? response.frame.texture : resolve.target.texture)
    return { meter, resolve, display: calls.at(-1) }
  }
  return { lens, source, response, draw, settings: renderer.domElement.dataset }
}

test('快门曝光只乘本次合成色，不改变测光输入或下一帧的白平衡', () => {
  const { draw, response, settings } = createView()
  const sky = { daylight: .78, warm: .42, blueHour: .12 }
  const reference = draw(1, { sky })
  const white = response.uniforms.campusWhite.value.clone()
  settings.lens = 'cinema'
  settings.photoEV = '1'
  draw(1.05, { sky })
  assert.deepEqual(response.uniforms.campusWhite.value, white)
  for (const ev of [-1, -.5, 0, .5, 1]) {
    settings.photoEV = String(ev)
    const shot = draw(1.2 + ev * .05, { sky, photo: true, instant: true })
    assert.deepEqual(response.uniforms.campusWhite.value, white.clone().multiplyScalar(2 ** ev))
    assert.equal(shot.meter.targetGrey, reference.meter.targetGrey)
    assert.equal(shot.meter.response, reference.meter.response)
  }
  const walk = draw(1.3, { sky })
  assert.deepEqual(response.uniforms.campusWhite.value, white)
  assert.equal(walk.resolve.feedback, 0)
  settings.lens = 'natural'
  draw(1.4, { sky, photo: true, instant: true })
  assert.deepEqual(response.uniforms.campusWhite.value, white)
  response.dispose()
})

test('重投影能把走动、转身和变焦后的同一世界点送回原来的像素', () => {
  const { lens, draw } = createView()
  const point = new T.Vector3(40.24, 1.37, -15.24)
  const old = point.clone().project(lens)
  const before = draw(1)
  assert.equal(before.resolve.feedback, 0)
  lens.position.x += .094
  lens.rotation.y = -.078
  lens.zoom = 1.14
  lens.updateProjectionMatrix()
  const after = draw(1.04)
  assert.ok(after.resolve.feedback > .45)
  assert.ok(Math.abs(after.meter.stepTime - .04) < 1e-8)
  const clipPoint = point.clone().project(lens)
  assert.ok(clipPoint.distanceTo(old) > .02)
  assert.ok(clipPoint.applyMatrix4(after.resolve.previousClip).distanceTo(old) < 1e-10)
  assert.equal(after.resolve.previous, before.resolve.target.texture)
  assert.equal(after.meter.previousMeter, before.meter.target.texture)
})

test('切校区、跳时、切机位、标签页恢复和改变画幅不保留历史', () => {
  const { lens, source, draw, response } = createView()
  function cut(t, options) {
    const { meter, resolve } = draw(t, options)
    assert.equal(meter.stepTime, -1)
    assert.equal(resolve.feedback, 0)
    assert.equal(response.uniforms.sampleAngle.value, 0)
  }
  cut(0)
  cut(.05, { key: 'west' })
  cut(.09)
  cut(.12, { hour: 19 })
  cut(.16)
  lens.position.z += 2
  cut(.19)
  lens.rotation.y += .8
  cut(.22)
  cut(1.9)
  assert.ok(draw(1.94).resolve.feedback > 0)
  source.setSize(390, 820)
  cut(1.98)
  assert.equal(response.frame.width, 390)
  assert.equal(response.frame.height, 820)
  response.reset()
  cut(2.02)
  assert.equal(cameraCut(null, lens.matrixWorld, .014), true)
})

test('跨门换坐标和重拍反射保留眼睛明暗适应，丢弃旧图，传送与长停顿仍重新测光', () => {
  const { lens, draw } = createView(true)
  draw(1)
  const previous = draw(1.016)
  const probe = draw(1.032, { invalidate: true })
  assert.ok(Math.abs(probe.meter.stepTime - .016) < 1e-8)
  assert.equal(probe.meter.previousMeter, previous.meter.target.texture)
  assert.equal(probe.resolve.feedback, 0)
  lens.position.set(0, 1.68, 8)
  lens.rotation.y = Math.PI
  const entered = draw(1.048, { key: 'hall', through: true, invalidate: true })
  assert.ok(Math.abs(entered.meter.stepTime - .016) < 1e-8)
  assert.equal(entered.meter.previousMeter, probe.meter.target.texture)
  assert.equal(entered.resolve.feedback, 0)
  assert.ok(draw(1.064, { key: 'hall' }).resolve.feedback > 0)
  assert.equal(draw(1.08, { key: 'floor', invalidate: true }).meter.stepTime, -1)
  assert.equal(draw(1.79, { through: true }).meter.stepTime, -1)
  assert.equal(draw(1.81, { through: true, hour: 20 }).meter.stepTime, -1)
  assert.equal(draw(1.85, { through: true, instant: true }).meter.stepTime, -1)
})

test('短暂停留、精细留影与减少动态效果不会继承上一张照片', () => {
  const { draw, response } = createView(true)
  draw(8)
  const smooth = draw(8.1)
  assert.ok(smooth.resolve.feedback > 0)
  const still = draw(8.2, { instant: true })
  assert.equal(still.meter.stepTime, -1)
  assert.equal(still.display.defines.LINEAR_INPUT, undefined)
  assert.equal(draw(8.22).resolve.feedback, 0)
  assert.equal(response.frame.texture.colorSpace, T.NoColorSpace)
  let disposed = 0
  response.frame.addEventListener('dispose', () => disposed++)
  response.dispose()
  assert.equal(disposed, 1)
  const linear = createView()
  assert.equal(linear.draw(0).display.defines.LINEAR_INPUT, 1)
  assert.equal(linear.response.frame.texture.colorSpace, T.SRGBColorSpace)
})

test('停住后低频刷新不旋转采样方向，继续走动才更新', () => {
  const { lens, draw, response } = createView()
  draw(0)
  lens.position.x += .08
  draw(.05)
  const angle = response.uniforms.sampleAngle.value
  assert.notEqual(angle, 0)
  for (let i = 1; i <= 12; i++) {
    draw(.05 + i * .1)
    assert.equal(response.uniforms.sampleAngle.value, angle)
  }
  lens.rotation.y += .02
  draw(1.34)
  assert.notEqual(response.uniforms.sampleAngle.value, angle)
})

test('微动不切换遮蔽方向，重拍倒影不重置相位，正常转身按取景变化渐进采样', () => {
  const { lens, draw, response } = createView()
  const angle = () => response.uniforms.sampleAngle.value
  draw(0)
  for (let i = 1; i <= 20; i++) {
    lens.rotation.y = (i % 2) * .00002
    lens.position.x = 40 + (i % 2) * .0002
    const { resolve } = draw(i / 60)
    assert.equal(angle(), 0)
    assert.equal(resolve.steady, false, '真实的微动仍要重投影')
  }
  lens.rotation.y = .01
  draw(.4)
  const first = angle()
  assert.ok(first > 0 && first < .05)
  const probe = draw(.42, { invalidate: true })
  assert.equal(probe.resolve.feedback, 0)
  assert.equal(angle(), first)
  lens.rotation.y += .2
  draw(.46)
  assert.ok(angle() - first > first && angle() - first <= .121)
  const last = angle()
  lens.near *= 8
  lens.updateProjectionMatrix()
  draw(.48)
  assert.equal(angle(), last)
  draw(.51, { through: true })
  assert.equal(angle(), 0)
})

test('同一远景机位逐像素取历史，变焦和偏轴取景重新对齐，跨门清空历史', () => {
  const { lens, draw } = createView()
  lens.position.set(-373.2, 41.05, 416.8)
  lens.rotation.set(.036, 1.567, -.08, 'YXZ')
  assert.equal(draw(1).resolve.steady, false)
  for (const t of [1.016, 1.1, 1.27, 1.32]) assert.equal(draw(t).resolve.steady, true)
  lens.zoom = 1.18
  lens.updateProjectionMatrix()
  const zoom = draw(1.41).resolve
  assert.equal(zoom.steady, false)
  assert.ok(zoom.feedback > 0)
  assert.ok(Math.abs(zoom.previousClip.elements[0] - 1 / lens.zoom) < 1e-8)
  assert.equal(draw(1.52).resolve.steady, true)
  lens.setViewOffset(640, 360, .25, -.125, 640, 360)
  assert.equal(draw(1.61).resolve.steady, false)
  assert.equal(draw(1.72).resolve.steady, true)
  const entered = draw(1.78, { through: true }).resolve
  assert.equal(entered.steady, false)
  assert.equal(entered.feedback, 0)
})

test('自适应近远裁面不移动取景，迈步后按新深度重投影，停稳首帧立即恢复清晰度', () => {
  const { lens, source, draw } = createView()
  source.samples = 4
  draw(1)
  lens.near = .007
  lens.far = 5000
  lens.updateProjectionMatrix()
  const { resolve } = draw(1.02)
  assert.equal(resolve.steady, true)
  assert.ok(resolve.feedback > 0)
  assert.deepEqual(resolve.zScale.toArray(), [1 / .007, 1 / 5000])
  const point = new T.Vector3(41, 2, -128)
  const before = point.clone().project(lens)
  lens.near = .52
  lens.position.x += .13
  lens.updateProjectionMatrix()
  const moving = draw(1.04).resolve
  assert.equal(moving.steady, false)
  assert.ok(moving.feedback > 0)
  assert.equal(moving.zScale.x, 1 / .52)
  const reprojected = point.clone().project(lens).applyMatrix4(moving.previousClip)
  assert.ok(reprojected.distanceTo(before) < 1e-10)
  const stop = draw(1.06).resolve
  assert.equal(stop.stopping, true)
  assert.ok(stop.feedback > 0)
  const rest = draw(1.08).resolve
  assert.equal(rest.stopping, false)
  assert.ok(rest.feedback > 0)
})
