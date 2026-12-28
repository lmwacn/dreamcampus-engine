import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import {
  createCampusCycle, createOutdoorLight, createSkyDome, daySeconds, readCampusOptions, periods, seasons, weatherNames,
} from '@dreamcampus/engine/campus'

test('不同学校读取同一组地点无关的选项，精确到分钟，旧链接交给原校解释', () => {
  assert.deepEqual(readCampusOptions('?time=07%3A24&condition=rain&season=autumn'), {
    hour: 7.4, season: 'autumn', condition: 'rain',
  })
  assert.deepEqual(readCampusOptions('?time=00:00'), { hour: 0 })
  assert.deepEqual(readCampusOptions(new URLSearchParams('sky=rain&weather=rain&view=a')), {})
  for (const { key, time, hour } of periods) {
    assert.deepEqual(readCampusOptions('?time=' + key), { hour })
    assert.deepEqual(readCampusOptions('?time=' + time), { hour })
  }
  for (const season of Object.keys(seasons))
    for (const condition of Object.keys(weatherNames))
      assert.deepEqual(readCampusOptions({ season, condition }), { season, condition })
  for (const invalid of ['time=24:00', 'time=12:60', 'season=toString', 'condition=__proto__', 'time=', 'time=1:00'])
    assert.throws(() => readCampusOptions(invalid), RangeError)
})

test('新校只需配置纬度和模型北向。任意旋转保留太阳高度，南北半球按当地季节取日长', () => {
  for (const params of [{ north: NaN }, { latitude: 91 }, { east: 0 }, { maxStep: -1 }])
    assert.throws(() => createCampusCycle(params), RangeError)
  const a = createCampusCycle({ latitude: 36 }).clock
  const b = createCampusCycle({ latitude: 36, north: 90 }).clock
  const c = createCampusCycle({ latitude: -36 }).clock
  const d = createCampusCycle({ latitude: -36, north: 402.5 }).clock
  for (const season of Object.keys(seasons)) {
    for (const sky of [a, b, c, d]) sky.update(0, season, 0)
    for (let h = 0; h < 24; h += .25) {
      for (const sky of [a, b, c, d]) sky.set(h)
      assert.ok(Math.abs(a.direction[0] - b.direction[2]) < 1e-10)
      assert.ok(Math.abs(a.direction[2] + b.direction[0]) < 1e-10)
      assert.ok(Math.abs(a.direction[2] + c.direction[2]) < 1e-10)
      assert.equal(a.elevation, c.elevation)
      assert.equal(a.elevation, d.elevation)
      assert.ok(Math.abs(Math.hypot(...d.direction) - 1) < 1e-10)
    }
  }
  c.set(6)
  assert.ok(c.elevation < 0)
  c.update(1, 'summer', 0)
  c.finish()
  assert.ok(c.elevation > 0)
})

test('同页两所学校独立走时，走路限步长，暂停、滚动时段、低帧率和后台互不影响', () => {
  const page = new EventTarget()
  const first = createCampusCycle({ hour: 11, maxStep: .09 })
  const other = createCampusCycle({ hour: 6 })
  const off = first.bindVisibility(page)
  const next = other.bindVisibility(page)
  assert.throws(() => first.bindVisibility(page))
  first.start()
  other.start({ hour: 0 })
  assert.equal(other.clock.text, '00:00')
  assert.equal(other.clock.playing, false)
  for (const now of [500, 1500, 20700, 500 + daySeconds * 1000]) {
    const { dt } = first.frame(now)
    assert.ok(dt <= .09)
    first.clock.update(dt, 'spring', .4)
    assert.equal(other.frame(now).changed, false)
    assert.equal(other.clock.text, '00:00')
  }
  assert.equal(first.clock.text, '11:00')
  const now = 500 + daySeconds * 1000
  assert.equal(first.frame(now + 1000, { motion: false }).dt, 0)
  assert.equal(first.clock.text, '11:02')
  first.frame(now + 2000, { time: false })
  assert.equal(first.frame(now + 3000, { time: false }).dt, .09)
  assert.equal(first.clock.text, '11:02')
  first.frame(now + 4000)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(first.frame(now + 100000), { dt: 0, changed: false })
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(first.frame(now + 200000), { dt: 0, changed: false })
  first.frame(now + 201000)
  assert.equal(first.clock.text, '11:04')
  off()
  next()
  first.start({ fixed: true })
  assert.equal(first.clock.playing, false)
  first.start({ reduced: true })
  assert.equal(first.clock.playing, false)
  first.clock.playing = true
  first.frame(0)
  first.frame(1000)
  assert.equal(first.clock.text, '11:06')
})

test('独立场地共享天色，干地默认不积水，雨雪与掉叶可逐校切换、释放', () => {
  const first = new T.Scene(), second = new T.Scene(), camera = new T.PerspectiveCamera()
  const cycle = createCampusCycle()
  assert.throws(() => cycle.attach(T, first, { condition: 'bad' }), RangeError)
  assert.equal(first.children.length, 0)
  const dry = cycle.attach(T, first)
  const wet = cycle.attach(T, second, { season: 'autumn', condition: 'rain' })
  assert.equal(dry.climate.wet, 0)
  assert.equal(wet.climate.rain, 1)
  assert.equal(wet.climate.wet, 1)
  wet.transition('winter', 'snow')
  const tick = (env) => {
    env.update(camera, .1)
    cycle.clock.update(.1, 'winter', env.climate.cloud, env.climate.rain)
  }
  for (let i = 0; i < 90; i++) tick(wet)
  assert.equal(wet.climate.snow, 1)
  assert.equal(wet.climate.rain, 0)
  assert.equal(dry.climate.snow, 0)
  assert.equal(dry.climate.wet, 0)
  tick(dry)
  assert.equal(cycle.clock.uniforms.campusRainCloud.value, 0)
  wet.dispose()
  dry.dispose()
  assert.equal(first.children.length + second.children.length, 0)
})

test('默认天球和外景灯能单独接入，投影随太阳移动，夜间转向月光，销毁保留外部贴图', () => {
  const { clock } = createCampusCycle({ latitude: 32.8, north: 18 })
  const scene = new T.Scene()
  scene.fog = new T.Fog(0x000000, 5, 200)
  const texture = new T.DataTexture(new Uint8Array(32 * 16 * 4).fill(200), 32, 16)
  let disposed = false
  texture.addEventListener('dispose', () => { disposed = true })
  assert.throws(() => createSkyDome(T, {}, { radius: 0 }), RangeError)
  assert.throws(() => createOutdoorLight(T, scene, clock, texture, { span: -1 }), RangeError)
  const rig = createOutdoorLight(T, scene, clock, texture, { span: 64, resolution: 1024 })
  assert.equal(rig.sky.material.uniforms.campusDay, clock.uniforms.campusDay)
  assert.equal(rig.sun.shadow.mapSize.width, 1024)
  const point = new T.Vector3()
  function at(hour) {
    clock.set(hour)
    rig.update(0, 'summer', { cloud: 0, rain: 0 })
    assert.ok(scene.fog.color.equals(rig.sky.material.uniforms.horizon.value))
    const angle = rig.sun.position.clone().normalize().dot(point.fromArray(clock.direction))
    assert.ok(Math.abs(angle - Math.sign(clock.elevation)) < 1e-10)
    return rig.sun.intensity
  }
  const morning = at(9)
  const midnight = at(0)
  assert.ok(midnight > 0 && morning > midnight * 10)
  rig.dispose()
  assert.equal(scene.children.length, 0)
  assert.equal(disposed, false)
  texture.dispose()
})

test('同一时钟重新绑定后，旧页面的清理函数不能解绑新页面', () => {
  const cycle = createCampusCycle()
  const page = new EventTarget()
  const old = cycle.bindVisibility(page)
  old()
  const stop = cycle.bindVisibility(page)
  old()
  cycle.frame(0)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(cycle.frame(2000), { dt: 0, changed: false })
  assert.equal(cycle.clock.text, '12:00')
  stop()
})

test('季节渐变中减少动态，漏发或迟到的偏好事件只处理一次，手动继续播放仍有效', () => {
  const cycle = createCampusCycle()
  const media = Object.assign(new EventTarget(), { matches: false })
  const changes = []
  const apply = (reduced) => {
    changes.push(reduced)
    if (reduced) cycle.clock.finish()
  }
  const unbind = cycle.bindMotionPreference(media, apply)
  assert.throws(() => cycle.bindMotionPreference(media, apply))
  cycle.start({ fixed: true })
  cycle.clock.update(0, 'summer', 0)
  cycle.clock.update(.05, 'winter', 0)
  cycle.frame(0)
  assert.equal(cycle.clock.moving, true)
  media.matches = true
  cycle.frame(17)
  assert.equal(cycle.clock.moving, false)
  cycle.clock.playing = true
  media.dispatchEvent(new Event('change'))
  cycle.frame(34)
  assert.equal(cycle.clock.playing, true)
  assert.deepEqual(changes, [true])
  media.matches = false
  media.dispatchEvent(new Event('change'))
  assert.deepEqual(changes, [true, false])
  unbind()
  media.matches = true
  media.dispatchEvent(new Event('change'))
  cycle.frame(51)
  assert.deepEqual(changes, [true, false])
  const stop = cycle.bindMotionPreference(media, apply)
  unbind()
  media.matches = false
  cycle.frame(68)
  assert.deepEqual(changes, [true, false, false])
  stop()
})
