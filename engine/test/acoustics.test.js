import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Walker } from '../src/walker.js'
import { createCampusSound } from '../src/acoustics.js'
import { relative, shoeMotion } from '../src/acousticsField.js'
import { createSamples } from '../src/acousticsSamples.js'

function setup() {
  const terrain = {
    height: () => 0, level: () => 0, contains: () => true, blocked: () => false, roof: () => 0,
  }
  const p = new Walker({ terrain, spawn: { x: 0, z: 0 } })
  const events = []
  const gait = shoeMotion((...event) => events.push(event))
  const scene = { space: 'open', surface: 'paving', climate: { wet: 0, rain: 0, snow: 0 } }
  const update = (dt = 0.05) => gait.update(p, dt, scene)
  update()
  function move(seconds, fps = 20, forward = 1, run = false) {
    for (let i = 0; i < seconds * fps; i++) {
      p.tick(1 / fps, { forward, run })
      update(1 / fps)
    }
  }
  return { p, events, scene, move, update, reset: gait.reset }
}

test('不同帧率下脚步随视线交替，加速时不把游戏里的每米都变成一次撞击', () => {
  for (const fps of [10, 30, 90]) {
    const { p, move, events } = setup()
    move(3, fps)
    const n = events.length
    assert.equal(n, 5)
    move(3, fps, 1, true)
    assert.equal(events.length - n, 8)
    events.forEach((e, i) => assert.equal(e[1], i % 2 ? 1 : -1))
    assert.ok(events.at(-1)[2] > events[0][2])
    p.terrain.blocked = () => true
    move(1, fps)
    assert.equal(events.length, 13)
  }
})

test('原地跳落有两声，瞬移、坐下、飞行和抬头没有误触发，导览按路程计步', () => {
  const { p, scene, update, move, events } = setup()
  p.jump()
  move(0.5, 20, 0)
  assert.equal(events.length, 0)
  move(0.5, 20, 0)
  assert.equal(events.length, 2)
  assert.ok(events[0][2] > events[1][2] && events[1][4] > 0)
  p.go({ x: 7, z: 9 })
  update()
  p.turn(1, 1)
  update()
  scene.seated = true
  move(1)
  scene.seated = false
  p.toggle()
  move(2)
  p.go({ x: 0, z: 0 })
  update()
  assert.equal(events.length, 2)
  for (let i = 0; i < 20; i++) {
    p.relocate(0.1 * i, 0)
    update()
  }
  assert.equal(events.length, 5)
})

test('连续过门换用楼内坐标，左右鞋底和下一步跟随鞋印，重新定位时清空', () => {
  const events = []
  const gait = shoeMotion((...event) => events.push(event))
  const { p, scene } = setup()
  gait.update(p, .05, scene)
  const inside = { ...scene, space: 'hall', surface: 'mat', climate: { ...scene.climate, wet: 1 },
    soleState: { soles: [.2, .9], phase: .85, next: 1 } }
  const local = { x: 112, z: 5, step: 0, eye: 1.68, y: 1.68, foot: 0, velocity: 0 }
  gait.update(local, .05, inside)
  assert.equal(events.length, 0)
  const advance = () => {
    local.z -= .32
    local.step += Math.PI
    gait.update(local, .08, inside)
  }
  advance()
  assert.equal(events[0][1], 1)
  assert.ok(events[0][3] > .1 && events[0][3] < .12)
  advance()
  advance()
  assert.equal(events[1][1], -1)
  assert.ok(events[1][3] > 0 && events[1][3] < .03)
  local.x += 9
  gait.update(local, .08, inside)
  advance()
  assert.equal(events.at(-1)[3], 0)
  assert.throws(() => gait.update({ ...local }, .05, { ...inside,
    soleState: { soles: [1, 1], phase: NaN, next: 0 } }), RangeError)
})

test('进门后原地放晴，双脚余水随鞋印清空，无声的停顿不打乱左右步相', () => {
  const { scene, move, update, events } = setup()
  scene.climate.wet = 1
  move(1)
  assert.equal(events.length, 2)
  scene.space = 'hall'
  scene.surface = 'tile'
  move(.5)
  assert.ok(events.at(-1)[3] > .045)
  const n = events.length
  scene.climate.wet = 0
  update()
  scene.climate.wet = 1
  move(3)
  assert.ok(events.length >= n + 4)
  for (const [i, event] of events.entries()) {
    assert.equal(event[1], i % 2 ? 1 : -1)
    if (i >= n) assert.equal(event[3], 0)
  }
})

test('鞋底带进的水由门垫吸走，棚下不会踩出积雪声，换点后不延续上个点的水', () => {
  const { scene, move, events, reset } = setup()
  scene.climate.wet = 1
  move(1)
  scene.space = 'hall'
  scene.surface = 'mat'
  move(1.25)
  scene.surface = 'tile'
  scene.climate.snow = 1
  move(1.25)
  for (let i = 0; i < 2; ++i) {
    assert.equal(events[i][3], 1)
    assert.equal(events[i + 2][0], 'mat')
    assert.equal(events[i + 4][0], 'tile')
    assert.ok(events[i + 2][3] < 0.15 && events[i + 4][3] < events[i + 2][3])
  }
  reset()
  move(1)
  assert.equal(events.at(-1)[3], 0)
  scene.space = 'open'
  scene.surface = 'track'
  move(1)
  assert.equal(events.at(-1)[0], 'snow')
  scene.sheltered = true
  move(1)
  assert.equal(events.at(-1)[0], 'track')
})

test('视点掉头时声源换耳，经过中心平滑，远处不残留声音', () => {
  const p = { x: 0, z: 0, yaw: 0 }, tree = { x: 10, z: 0, radius: 10 }
  assert.ok(relative(p, tree).pan > 0.6)
  assert.equal(relative(p, tree).level, 0.5)
  p.yaw = Math.PI
  assert.ok(relative(p, tree).pan < -0.6)
  p.x = 10
  assert.ok(Math.abs(relative(p, tree).pan) < 0.001)
  p.x = 41
  assert.equal(relative(p, tree).level, 0)
  assert.throws(() => relative(p, { ...tree, radius: 0 }), /半径/)
})

test('鞋声和户外短声在本机一次生成复用，无截幅；走廊晚期反射长于房间', () => {
  const rate = 44100
  const samples = createSamples({
    sampleRate: rate,
    createBuffer(channels, length) {
      const data = Array.from({ length: channels }, () => new Float32Array(length))
      return { getChannelData: (i) => data[i] }
    },
  })
  for (const name of ['paving', 'wood', 'tile', 'soil', 'grass', 'mat', 'metal', 'track', 'snow',
    'drip', 'splash', 'bird', 'insect']) {
    for (let v = 0; v < 4; v++) {
      const sample = samples.sample(name, v)
      assert.equal(samples.sample(name, v), sample)
      const d = sample.getChannelData(0)
      const peak = d.reduce((a, b) => Math.max(a, Math.abs(b)), 0)
      assert.ok(peak < 1 && peak > 0.03, name + v)
    }
  }
  const hall = samples.reflection('hall'), room = samples.reflection('room')
  assert.ok(hall.getChannelData(0).length > 2 * room.getChannelData(0).length)
  assert.notDeepEqual(hall.getChannelData(0), hall.getChannelData(1))
})

test('显式开启前不初始化，首次被拒时恢复关闭，销毁后不允许再开启', async (t) => {
  const previous = globalThis.AudioContext
  t.after(() => {
    if (previous) globalThis.AudioContext = previous
    else delete globalThis.AudioContext
  })
  let started = 0, closed = 0
  globalThis.AudioContext = class {
    constructor() { started++ }
    async resume() { throw new Error('无法打开音频设备') }
    async close() { closed++ }
  }
  const sound = createCampusSound()
  sound.update(null, 0)
  assert.equal(started, 0)
  await assert.rejects(sound.setEnabled(true), /音频设备/)
  assert.equal(sound.enabled, false)
  assert.equal(closed, 1)
  await sound.dispose()
  await assert.rejects(sound.setEnabled(true), /已销毁/)
})

test('页面在解锁期间隐藏，过期的成功通知不接通声音，手动暂停优先于页面恢复', async (t) => {
  const previous = { AudioContext: globalThis.AudioContext, document: globalThis.document }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  })
  const doc = Object.assign(new EventTarget(), { defaultView: new EventTarget(), hidden: false })
  globalThis.document = doc
  const calls = []
  let unlock
  const activation = new Promise((resolve) => { unlock = resolve })
  globalThis.AudioContext = class {
    resume() {
      calls.push('resume')
      if (calls.length === 1) return activation
      return Promise.reject(new Error('无法恢复音频'))
    }
    async suspend() { calls.push('suspend') }
    async close() { calls.push('close') }
  }
  let report
  const problem = new Promise((resolve) => { report = resolve })
  const sound = createCampusSound({ onError: report })
  const started = sound.setEnabled(true)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  // 即使浏览器一直不回复第一次 resume，界面也应当先结束等待。
  await started
  unlock()
  assert.deepEqual(calls, ['resume', 'suspend'])
  assert.equal(sound.enabled, true)
  sound.pause(true)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(calls.filter((name) => name === 'resume').length, 1)
  sound.pause(false)
  assert.match((await problem).message, /恢复音频/)
  assert.equal(sound.enabled, false)
  assert.equal(calls.at(-1), 'close')
  await sound.dispose()
})
