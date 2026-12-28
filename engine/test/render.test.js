import assert from 'node:assert/strict'
import test from 'node:test'
import { createRenderTimer } from '@dreamcampus/engine/timing'
import { createCampusCycle } from '@dreamcampus/engine/campus'

test('静止画面的刷新率独立于屏幕，90 Hz 和 144 Hz 不丢掉取整余量', () => {
  for (const screen of [15, 30, 60, 90, 120, 144, 165]) {
    for (const fps of [4, 8, 10, 12.5, 15, 20]) {
      const timer = createRenderTimer()
      let paints = 0, seconds = 0
      for (let i = 0; i <= screen * 12; i++) {
        const elapsed = timer.step(Math.round(i * 1000 / screen), { fps })
        if (elapsed === null) continue
        paints++
        seconds += elapsed
      }
      assert.equal(paints, 1 + Math.min(fps, screen) * 12, screen + ' Hz 刷新到 ' + fps)
      assert.ok(Math.abs(seconds - 12) < 1e-9)
    }
  }
})

test('相机立即响应，卡顿后不连续补绘，停画后可按需重绘静帧', () => {
  const timer = createRenderTimer()
  assert.equal(timer.step(0), 0)
  assert.equal(timer.step(16), null)
  assert.equal(timer.step(32, { force: true }), .032)
  assert.equal(timer.step(50), null)
  assert.equal(timer.step(82), .05)
  assert.equal(timer.step(5000), .3)
  assert.equal(timer.step(5016), null)
  assert.equal(timer.step(5050), .05)
  assert.equal(timer.step(5066, { fps: 0 }), null)
  assert.equal(timer.step(5200, { fps: 0, force: true }), 0)
  assert.equal(timer.step(5250, { fps: 15 }), 0)
  assert.throws(() => timer.step(5200), RangeError)
  timer.suspend()
  for (const invalid of [-1, Infinity, NaN]) assert.throws(() => timer.step(0, { fps: invalid }), RangeError)
  assert.throws(() => timer.step(NaN), RangeError)
  assert.equal(timer.step(1), 0)
})

test('运动、天空与绘制按各自的时间推进，暂停与后台恢复重置三者基准', () => {
  const page = new EventTarget()
  const cycle = createCampusCycle({ hour: 12, maxStep: .09 })
  const release = cycle.bindVisibility(page)
  cycle.frame(0)
  assert.equal(cycle.renderStep(0), 0)
  assert.equal(cycle.frame(1000).dt, .09)
  assert.equal(cycle.renderStep(1000), .3)
  assert.equal(cycle.clock.text, '12:02')
  cycle.frame(1016, { active: false })
  cycle.frame(6500)
  assert.equal(cycle.renderStep(6500), 0)
  page.dispatchEvent(new Event('visibilitychange'))
  cycle.frame(500000)
  assert.equal(cycle.renderStep(500000), 0)
  assert.equal(cycle.clock.text, '12:02')
  release()
})
