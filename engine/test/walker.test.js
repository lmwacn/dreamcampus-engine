import test from 'node:test'
import assert from 'node:assert/strict'
import { boxTerrain, resumeStop, Walker } from '../src/walker.js'

const spawn = { x: 0, z: 0 }
const flat = (obstacles = []) => boxTerrain({
  height: () => 0, contains: (x, z) => Math.abs(x) <= 30 && Math.abs(z) <= 30, obstacles,
})
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' ≠ ' + b)

test('在同一楼层接续已保存的漫游，跳跃时断开会就地落地', () => {
  const terrain = flat()
  terrain.level = (x, z, from) => Math.abs(from - 3.6) < 0.2 ? 3.6 : from < 0.2 ? 0 : -Infinity
  const p = new Walker({ terrain, spawn })
  const room = q => q.foot >= 3.6 ? 'main/inside/red/2' : 'main/outside'
  const saved = { x: 5, y: 4.56, z: 8, yaw: 1.2, pitch: -0.1, flying: false, scene: 'main/inside/red/2' }
  const stop = resumeStop(p, saved, room)
  assert.deepEqual(stop, { x: 5, foot: 3.6, z: 8, yaw: 1.2, pitch: -0.1 })
  assert.equal(resumeStop(p, { ...saved, y: 2.8 }, room), null)
  assert.equal(resumeStop(p, { ...saved, scene: 'main/outside' }, room), null)
  assert.equal(p.x, 0)
  assert.equal(p.foot, 0)
  p.go(stop)
  assert.equal(room(p), saved.scene)
  near(p.y, 3.6 + p.eye)
})

test('接续飞行时还原眼高，拒绝超界、撞墙和无效存档', () => {
  const p = new Walker({ terrain: flat([{ x: 4, z: 2, w: 2, d: 2, h: 3 }]), spawn })
  const room = () => 'main/outside'
  const saved = { x: 4, y: 11, z: 2, yaw: 0, pitch: -0.3, flying: true, scene: room() }
  for (const updates of [{ y: 70 }, { x: 60 }, { y: 1 }, { y: 0, flying: false }, { yaw: NaN }, { pitch: 2 }])
    assert.equal(resumeStop(p, { ...saved, ...updates }, room), null)
  assert.equal(resumeStop(p, null, room), null)
  p.go(resumeStop(p, saved, room))
  assert.equal(p.flying, true)
  near(p.y, 11 + p.eye)
  near(p.foot, 0)
})

test('学校可设置速度，斜跑不加速，旋转后前进方向跟随镜头', () => {
  const p = new Walker({ terrain: flat(), spawn, walkSpeed: 3 })
  p.tick(1, { forward: 1, right: 1 })
  near(Math.hypot(p.x, p.z), 3)
  p.go(spawn)
  p.turn(Math.PI / 2, 0)
  p.tick(1, { forward: 1, run: true })
  near(p.x, 9.6)
  near(p.z, 0)
  p.tick(5, { forward: 1, run: true })
  assert.ok(p.x <= 30 && p.x > 29.99)
})

test('薄墙不穿透，沿墙滑动，跨过门槛但不能直接登上高台', () => {
  const terrain = flat([{ x: 1, z: 0, w: 0.02, d: 20, h: 2 }])
  terrain.level = (x, z, from) => z > -1 ? 0 : z > -3 ? 0.15 : -Infinity
  const p = new Walker({ terrain, spawn })
  p.tick(1, { forward: 1, right: 1, run: true })
  assert.ok(p.x < 0.74 && p.x > 0.7 && p.z <= -2.99 && p.z > -3)
  near(p.y, 1.8)
})

test('多层地面由学校查询，跳跃后落在本层，切换点位不保留旧速度', () => {
  const terrain = flat()
  terrain.level = (x, z, from) => from >= 3 ? 3 : 0
  const p = new Walker({ terrain, spawn: { ...spawn, foot: 3 } })
  p.jump()
  p.tick(0.1, { right: 1 })
  assert.ok(p.y > 4.65)
  for (let i = 0; i < 60; i++) p.tick(0.02, {})
  near(p.y, 4.65)
  p.jump()
  p.go(spawn)
  near(p.y, 1.65)
  near(p.velocity, 0)
})

test('棚下禁止起飞，飞越后不能穿顶降落，回到空地再降落', () => {
  const terrain = flat([{ x: 0, z: 0, w: 3, d: 3, h: 5, overhead: true }])
  const p = new Walker({ terrain, spawn, maxAltitude: 15 })
  assert.equal(p.toggle(), false)
  p.go({ x: 0, z: 3 })
  assert.equal(p.toggle(), true)
  for (let i = 0; i < 65; i++) p.tick(0.05, { vertical: 1 })
  near(p.y, 15)
  p.tick(3 / p.speed.flySpeed, { forward: 1 })
  for (let i = 0; i < 65; i++) p.tick(0.05, { vertical: -1 })
  near(p.y, 6.67)
  assert.equal(p.toggle(), false)
  p.tick(3 / p.speed.flySpeed, { forward: 1 })
  assert.equal(p.toggle(), true)
  for (let i = 0; i < 40; i++) p.tick(0.05, {})
  near(p.y, 1.65)
})

test('同一键可中断降落并悬停，落地前不会随方向键穿入相邻建筑', () => {
  const p = new Walker({ terrain: flat(), spawn: { ...spawn, altitude: 15 } })
  p.toggle()
  assert.equal(p.landing, true)
  p.tick(0.1, { right: 1, vertical: 1 })
  near(p.x, 0)
  assert.ok(p.y < 15)
  const hold = p.y
  p.toggle()
  p.tick(0.1, {})
  near(p.y, hold)
  assert.ok(p.flying && !p.landing)
  p.tick(0.1, { forward: 1, vertical: 1, run: true })
  near(p.z, -1.968)
  near(p.lift, hold + 2.2)
  p.toggle()
  for (let i = 0; i < 80; i++) p.tick(0.05, {})
  assert.ok(!p.flying && !p.landing)
  near(p.height, p.eye)
})

test('学校可限制室内起飞，过门时保留相对跳跃高度与步行距离', () => {
  const terrain = flat()
  terrain.flightBlock = () => 'inside'
  terrain.transition = (player, x, z) => {
    player.relocate(x, z, 0.35)
    return true
  }
  const p = new Walker({ terrain, spawn })
  let reason
  assert.equal(p.toggle((why) => { reason = why }), false)
  assert.equal(reason, 'inside')
  p.jump()
  p.tick(0.1, {})
  const above = p.y - p.foot
  p.move(1, 0, 0.4)
  near(p.walkDistance, 0.4)
  near(p.z, -0.4)
  near(p.foot, 0.35)
  near(p.y - p.foot, above)
  assert.throws(() => p.relocate(0, 1, -Infinity), RangeError)
})
