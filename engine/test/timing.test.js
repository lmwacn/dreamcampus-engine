import assert from 'node:assert/strict'
import test from 'node:test'
import { createDayClock, createFrameTimer, daySeconds } from '../src/timing.js'
import { createSkyClock } from '../src/sky.js'

const rad = Math.PI / 180
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' 与 ' + b + ' 不符')

test('不同刷新率、长帧与无绘制的区间都用 12 分钟走完一天', () => {
  assert.equal(daySeconds, 720)
  const origin = 8500103.5
  for (const step of [1000 / 144, 1000 / 60, 1000 / 15, 500, 2427, 90000]) {
    const clock = createDayClock(7.4)
    assert.equal(clock.playing, true)
    clock.frame(origin)
    let previous = origin
    for (const [elapsed, text] of [
      [1, '07:26'], [60, '09:24'], [360, '19:24'], [498, '00:00'],
      [719.5, '07:23'], [720, '07:24'], [1440, '07:24'],
    ]) {
      const end = origin + elapsed * 1000
      for (let t = previous + step; t < end; t += step) clock.frame(t)
      clock.frame(end)
      assert.equal(clock.text, text, step + ' 毫秒步长，经过 ' + elapsed + ' 秒')
      near(clock.hour, (7.4 + elapsed / 30) % 24)
      previous = end
    }
  }
})

test('暂停、页面挂起与手动拖动都不补算停留时长', () => {
  const clock = createDayClock(23 + 59 / 60)
  clock.frame(0)
  clock.frame(500)
  assert.equal(clock.text, '00:00')
  clock.frame(501, false)
  clock.frame(172800000)
  assert.equal(clock.text, '00:00')
  clock.frame(172801000)
  assert.equal(clock.text, '00:02')
  clock.suspend()
  clock.frame(173800000)
  clock.playing = false
  clock.frame(173840000)
  assert.equal(clock.text, '00:02')
  clock.playing = true
  clock.frame(174800000)
  clock.frame(174801000)
  assert.equal(clock.text, '00:04')
  clock.set(14.5)
  clock.frame(200000000)
  assert.equal(clock.text, '14:30')
  assert.equal(clock.playing, false)
  assert.throws(() => clock.frame(NaN), RangeError)
  assert.throws(() => createDayClock(Infinity), RangeError)
})

test('暂停中的时段过渡从中断处继续，切回自动走时从当前时刻出发', () => {
  const a = createDayClock(11)
  const b = createDayClock(11)
  for (const c of [a, b]) {
    c.seek(22, 35 * rad, 21 * rad)
    c.frame(400)
    c.frame(1900)
  }
  const dusk = a.hour
  assert.ok(dusk > 11 && dusk < 22)
  a.suspend()
  a.frame(24000)
  assert.equal(a.hour, dusk)
  a.frame(27000)
  b.frame(4900)
  near(a.hour, b.hour)
  a.playing = true
  const resumed = a.hour
  a.frame(30000)
  a.frame(33000)
  near(a.hour, resumed + 0.1)
  b.finish()
  assert.equal(b.text, '22:00')
  assert.equal(b.moving, false)
})

test('留影补绘不推进时刻，卡顿不加速风雨，暂停昼夜不会改变风速', () => {
  const sky = createSkyClock({ hour: 8 })
  sky.frame(0)
  for (let i = 0; i < 8; i++) sky.update(0, 'autumn', 1, 1)
  assert.equal(sky.text, '08:00')
  sky.frame(3000)
  sky.update(0.09, 'autumn', 1, 1)
  assert.equal(sky.text, '08:06')
  near(sky.uniforms.campusRainTime.value, 0.09)
  const wind = sky.uniforms.campusWind.value
  sky.playing = false
  sky.frame(3900)
  sky.update(0.09, 'autumn', 1, 1)
  near(sky.uniforms.campusWind.value, 2 * wind)
  assert.equal(sky.text, '08:06')
})


test('走路的帧步长单独限幅，后台恢复时不补步，慢帧仍按实时时间走表', () => {
  for (const bound of [0.09, 0.12]) {
    const frames = createFrameTimer(bound)
    const clock = createDayClock(12)
    const tick = (now, visible = true) => {
      clock.frame(now, visible)
      return frames.step(now, visible)
    }
    assert.equal(tick(30), 0)
    near(tick(46), 0.016)
    assert.equal(tick(46), 0)
    assert.equal(tick(60030), bound)
    assert.equal(clock.text, '14:00')
    assert.equal(tick(70030, false), 0)
    assert.equal(tick(970030), 0)
    assert.equal(clock.text, '14:00')
    near(tick(970043), 0.013)
    assert.throws(() => frames.step(970042), RangeError)
    assert.throws(() => clock.frame(970042), RangeError)
    frames.suspend()
    clock.suspend()
    assert.equal(tick(0), 0)
    near(tick(35), 0.035)
    assert.throws(() => frames.step(NaN), RangeError)
  }
  for (const bad of [0, -1, Infinity, NaN]) assert.throws(() => createFrameTimer(bad), RangeError)
})
