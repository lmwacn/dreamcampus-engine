import test from 'node:test'
import assert from 'node:assert/strict'
import { createSkyClock, skyShader } from '../src/sky.js'
import { rainOnGlass } from '../src/environment.js'

test('云层独立于时钟，自动循环跨过午夜，暂停保留时刻', () => {
  const c = createSkyClock({ hour: 23.9 })
  c.update(1, 'summer', 0)
  assert.equal(c.text, '23:54')
  assert.ok(c.uniforms.campusWind.value > 0)
  assert.equal(c.playing, true)
  c.frame(0)
  c.frame(6000)
  c.update(0.12, 'summer', 0.5)
  assert.equal(c.text, '00:06')
  assert.equal(c.daylight, 0)
  c.playing = false
  c.frame(8000)
  c.update(2, 'summer', 0.5)
  assert.equal(c.text, '00:06')
  c.set(23.9)
  c.seek(0.1)
  c.frame(8000)
  c.frame(9840)
  c.update(1.84, 'summer', 0.5)
  assert.equal(c.text, '00:00')
  c.frame(12340)
  c.update(2.5, 'summer', 0)
  assert.equal(c.moving, false)
  assert.equal(c.text, '00:06')
  c.playing = true
  c.frame(12340)
  c.frame(732340)
  c.update(720, 'summer', 0)
  assert.equal(c.text, '00:06')
})

test('预设沿时间正向经过黄昏，晨昏靠近地平线时放缓，跨帧步长可复现', () => {
  const clock = createSkyClock({ hour: 7.4 })
  clock.update(0, 'summer', 0)
  clock.seek(21)
  let evening = 0,
    noon = 0,
    prev = clock.hour
  clock.frame(0)
  for (let i = 0; i < 600; i++) {
    clock.frame(((i + 1) * 1000) / 60)
    clock.update(1 / 60, 'summer', 0)
    assert.ok(clock.hour >= prev)
    if (Math.abs(clock.elevation) < 0.12) evening++
    if (clock.hour >= 11.4 && clock.hour < 12.6) noon++
    prev = clock.hour
  }
  assert.ok(evening > noon * 2)
  assert.equal(clock.hour, 21)
  assert.equal(clock.moving, false)
  clock.seek(7.4)
  clock.frame(10000)
  clock.frame(19000)
  clock.update(9, 'summer', 0)
  assert.equal(clock.text, '07:24')
  assert.equal(clock.moving, false)
})

test('云纹理与日月同向取样，厚云削弱晴天直射，阴雨天不重复压暗', () => {
  const c = createSkyClock({ hour: 12 })
  const data = new Uint8ClampedArray(64 * 32 * 4)
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 64; x++) if (x >= 56) data.fill(255, (64 * y + x) * 4, (64 * y + x + 1) * 4)
  c.setCloudMap({ data, width: 64, height: 32 })
  assert.equal(c.beam, 0.48)
  c.update(0, 'summer', 1, 0.65)
  assert.equal(c.beam, 1)
  assert.equal(c.uniforms.campusStorm.value, 0.65)
  c.update(50, 'summer', 0)
  assert.equal(c.beam, 1)
  assert.throws(() => c.setCloudMap({ width: 2, height: 1, data: new Uint8Array(3) }))
  assert.throws(() => c.update(0, 'summer', 1, NaN))
})

test('低云跨过交接点时遮光连续，手动调时不重置风，暂停后云层不再平移', () => {
  const clock = createSkyClock({ hour: 15 })
  const data = new Uint8ClampedArray(128 * 64 * 4)
  for (let i = 0; i < data.length; i += 4) {
    const grey = 135 + 97 * Math.sin(i * 0.112) * Math.cos(Math.floor(i / 512) * 0.6)
    data.set([grey, grey, grey + 16, 255], i)
  }
  clock.setCloudMap({ data, width: 128, height: 64 })
  clock.update(63.9999, 'summer', 0)
  const expected = clock.beam
  const previous = Array.from(clock.uniforms.campusFlow.value)
  clock.update(0.0002, 'summer', 0)
  const current = Array.from(clock.uniforms.campusFlow.value)
  assert.ok(previous[3] > 0.9999 && current[3] < 0.0001)
  assert.equal(current[1], previous[2])
  assert.ok(Math.abs(clock.beam - expected) < 0.001)
  clock.set(16)
  clock.update(0, 'summer', 0)
  assert.deepEqual(Array.from(clock.uniforms.campusFlow.value), current)
  const other = createSkyClock({ hour: 16 })
  other.setCloudMap({ data, width: 128, height: 64 })
  other.update(64.0001, 'summer', 0)
  assert.ok(Math.abs(other.beam - clock.beam) < 1e-6)
})

test('外窗水流按降雨秒数滑动，调时不跳跃，暂停和雨停时不继续流动', () => {
  const clock = createSkyClock()
  const shader = { uniforms: {}, fragmentShader: 'void main(){}' }
  assert.throws(() => rainOnGlass(shader, {}))
  rainOnGlass(shader, clock.uniforms)
  assert.throws(() => rainOnGlass(shader, clock.uniforms))
  const { campusRunletTime, campusRunletRain } = shader.uniforms
  clock.update(1, 'spring', 1, 0.6)
  assert.equal(campusRunletTime.value, 1)
  assert.equal(campusRunletRain.value, 0.6)
  clock.set(6)
  clock.update(0, 'spring', 1, 0.6)
  assert.equal(campusRunletTime.value, 1)
  clock.playing = true
  clock.update(2, 'spring', 1, 1)
  assert.equal(campusRunletTime.value, 3)
  clock.update(0.05, 'spring', 1, 0)
  assert.equal(campusRunletRain.value, 0)
  assert.equal(campusRunletTime.value, 0)
})

test('窗灯在夜深后渐熄，值班夜灯跨午夜保持，清晨复明', () => {
  const c = createSkyClock()
  const read = (h) => {
    c.set(h)
    return c.occupancy
  }
  assert.equal(read(21), 1)
  assert.ok(read(23.5) < read(22.5) && read(23) > read(0))
  assert.ok(Math.abs(read(23.999) - read(0)) < 0.001)
  assert.ok(read(2) > 0.07 && read(2) < 0.09)
  assert.ok(read(5) > read(3))
  assert.equal(read(7), 1)
})

test('季节影响日长和正午高度，校区东西方向可反转，太阳方位与光源一致', () => {
  const c = createSkyClock({ hour: 6 })
  const other = createSkyClock({ hour: 6, east: -1 })
  c.update(0, 'summer', 0)
  assert.ok(c.direction[0] > 0 && c.direction[0] === -other.direction[0])
  assert.ok(c.elevation > 0)
  c.update(0.2, 'winter', 0)
  assert.ok(c.elevation > 0)
  c.update(8, 'winter', 0)
  assert.ok(c.elevation < 0)
  c.set(12)
  const winter = c.elevation
  c.update(8, 'summer', 0)
  assert.ok(c.elevation > winter + 0.5)
  for (let h = 0; h < 24; h += 0.25) {
    c.set(h)
    const [x, y, z] = c.direction
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-8)
    assert.ok(Math.abs(Math.sin(c.azimuth) * Math.cos(c.elevation) - x) < 1e-8)
    assert.ok(Math.abs(-Math.cos(c.azimuth) * Math.cos(c.elevation) - z) < 1e-8)
  }
})

test('时间跳转可从中途打断，非法输入会报错', () => {
  const c = createSkyClock({ hour: 7.4 })
  assert.equal(c.text, '07:24')
  c.seek(14.5)
  c.frame(0)
  c.frame(2000)
  c.update(2, 'autumn', 0.4)
  const mid = c.hour
  c.seek(21)
  c.update(0, 'autumn', 0.4)
  assert.equal(c.hour, mid)
  c.set(21)
  assert.equal(c.moving, false)
  assert.equal(c.daylight, 0)
  assert.throws(() => c.set(NaN))
  assert.throws(() => c.update(1, 'unknown', 0))
  assert.throws(() => skyShader('invalid'))
})

test('减少动态时结束调时和季节偏转，保留已走过的云层相位', () => {
  const clock = createSkyClock({ hour: 7 })
  clock.update(0, 'summer', 0)
  clock.seek(13.5)
  clock.frame(0)
  clock.frame(1500)
  clock.update(1.5, 'winter', 0)
  const wind = clock.uniforms.campusWind.value
  assert.ok(clock.moving)
  clock.finish()
  assert.ok(!clock.moving)
  assert.equal(clock.text, '13:30')
  assert.equal(clock.uniforms.campusWind.value, wind)
  const expected = createSkyClock({ hour: 13.5 })
  expected.update(0, 'winter', 0)
  assert.deepEqual(clock.direction, expected.direction)
  clock.playing = true
  clock.finish()
  assert.equal(clock.playing, false)
})

test('晨昏跟随季节日长，午夜前后天光、城市灯光和教室作息连续', () => {
  for (const season of ['winter', 'spring', 'summer', 'autumn']) {
    const clock = createSkyClock({ hour: 0, latitude: 35.08 })
    clock.update(0, season, 0)
    const phases = new Set()
    let dawn = 0, dusk = 0, peak = 0, previous
    for (let minute = 0; minute <= 1440; minute++) {
      clock.set(minute / 60)
      const { daylight, blueHour, occupancy, direction, phase, uniforms } = clock
      const values = [daylight, blueHour, occupancy, uniforms.campusCityLight.value, ...direction]
      if (previous)
        for (let j = 0; j < values.length; j++)
          assert.ok(Math.abs(values[j] - previous[j]) < 0.047, season + ' ' + minute + ' ' + j)
      previous = values
      phases.add(phase)
      if (phase === '拂晓' && blueHour > 0.94) dawn++
      if (phase === '入夜' && blueHour > 0.94) dusk++
      if (daylight === 1) peak++
    }
    assert.ok(dawn >= 5 && dusk >= 5)
    assert.ok(season === 'summer' ? peak > 720 : season !== 'winter' || peak < 570)
    assert.deepEqual([...phases], ['凌晨','拂晓','清晨','上午','正午','午后','黄昏','入夜','夜晚','深夜'])
    clock.set(18)
    if (season === 'winter') assert.equal(clock.phase, '入夜')
    if (season === 'summer') assert.ok(clock.elevation > 0)
  }
})
