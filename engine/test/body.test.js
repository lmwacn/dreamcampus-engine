import test from 'node:test'
import assert from 'node:assert/strict'
import { resumeStop, volumeIndex, Walker } from '../src/walker.js'

function course(spawn = { x: 0, z: 0 }, options = {}) {
  const shapes = volumeIndex({ radius: .24 })
  const terrain = {
    contains: (x, z) => Math.abs(x) < 50 && Math.abs(z) < 50,
    height: () => 0,
    level: (x, z, from) => from < .35 ? 0 : -Infinity,
    volumes(x, z, add) {
      add(-Infinity, 0)
      shapes.query(x, z, add)
    },
  }
  const p = new Walker({ terrain, spawn, ...options })
  return { p, box: shapes.box }
}

function near(a, b, tolerance = 1e-6) {
  assert.ok(Math.abs(a - b) < tolerance, a + ' ≠ ' + b)
}

test('逐层查找外廊，越过栏杆、碰到梁底、降到本层、重新起飞和飞出', () => {
  const { p, box } = course({ x: 0, z: 2, altitude: 5.65 })
  box(-4, 3.4, -4, 4, 3.6, 0)
  box(-4, 7, -4, 4, 7.2, 0)
  box(-4, 3.6, -.1, 4, 4.75, 0)
  box(-4, 3.6, -4, 4, 7, -3.95)
  p.tick(.35, { forward: 1 })
  near(p.z, .24, .005)
  p.tick(.3, { vertical: 1 })
  p.tick(.3, { forward: 1 })
  assert.ok(p.z < -2)
  p.tick(.5, { vertical: 1, run: true })
  near(p.y - p.eye + p.bodyHeight, 7)
  p.tick(.35, { forward: 1, run: true })
  near(p.z, -3.71, .005)
  assert.ok(p.toggle())
  p.tick(2, {})
  assert.ok(p.grounded)
  near(p.foot, 3.6)
  assert.ok(p.toggle())
  p.tick(1, {})
  assert.ok(p.y > 3.6 + p.eye && p.y < 6)
  p.tick(.6, { vertical: 1 })
  p.tick(.7, { forward: -1 })
  assert.ok(p.z > 1 && p.y < 7)
  p.tick(.5, {})
  assert.ok(p.y < 7)
})

test('无栏杆的屋顶可落脚和行走，越过边缘保留惯性，在中间雨棚着地', () => {
  const { p, box } = course({ x: 0, z: 0, altitude: 24 })
  box(-3, 17.8, -3, 1, 18, 3, true, 0)
  box(1.3, 5.98, -2, 8, 6, 2, true, 0)
  p.toggle()
  p.tick(3, {})
  assert.ok(p.grounded)
  near(p.foot, 18)
  p.tick(.5, { right: 1 })
  assert.ok(!p.grounded && p.velocity < 0 && p.y > 17 + p.eye)
  const distance = p.walkDistance
  p.turn(Math.PI, 0)
  p.tick(2, {})
  assert.ok(p.grounded && p.x > 4 && p.x < 5)
  near(p.foot, 6)
  near(p.walkDistance, distance)
  p.tick(1, { right: -1, run: true })
  assert.ok(p.x > 8 && p.y < 6 + p.eye)
  p.tick(2, {})
  near(p.y, p.eye)
})

test('跳过矮障碍并保留起跳速度，不能空中连跳，碰头后回落', () => {
  const { p, box } = course()
  box(.9, 0, -1, 1, .45, 1)
  p.tick(.28, { right: 1 })
  near(p.x, .66, .005)
  p.go({ x: 0, z: 0 })
  p.jump()
  p.tick(.3, { right: 1 })
  const vy = p.velocity
  p.jump()
  near(p.velocity, vy)
  p.tick(.6, {})
  assert.ok(p.grounded && p.x > 1.9)
  box(1.7, 2.2, -1, 4, 2.33, 1)
  p.jump()
  p.tick(.1, {})
  near(p.y - p.eye + p.bodyHeight, 2.2)
  assert.ok(p.velocity <= 0)
  p.tick(.5, {})
  assert.ok(p.grounded)
})

test('起跳碰到高栏杆不穿过，快速飞行和斜向滑动不穿薄墙', () => {
  const { p, box } = course()
  box(.9, 0, -5, .91, 1.12, 5)
  p.jump()
  p.tick(1, { right: 1, run: true })
  assert.ok(p.grounded && p.x < .67)
  box(.9, 1.12, -5, .91, 10, 5)
  p.go({ x: 0, z: 0, altitude: 5 })
  p.tick(.25, { right: 1, forward: 1, run: true })
  assert.ok(p.x < .67 && p.z < -3)
})

test('主动起飞接住下落，打断降落悬停，无需地面连续或上方露天', () => {
  const { p, box } = course({ x: 0, z: 0, foot: 8 })
  box(-3, 7.9, -2, .4, 8, 2)
  box(-3, 11, -2, 5, 11.1, 2)
  p.tick(.45, { right: 1 })
  assert.ok(p.velocity < 0)
  const y = p.y
  assert.ok(p.toggle())
  p.tick(.6, {})
  near(p.y, y)
  p.toggle()
  p.tick(.1, {})
  assert.ok(p.landing && p.y < y)
  p.toggle()
  const hold = p.y
  p.tick(.5, {})
  near(p.y, hold)
  assert.ok(p.flying)
})

test('起落、贴楼板飞行和存档都按实际高度层，不能穿透或在细杆上降落', () => {
  const { p, box } = course()
  box(-3, 3.45, -3, 3, 3.6, 3)
  box(1.1, 0, -1, 1.2, 1, 1, false)
  const room = q => q.flying ? 'air' : 'outside'
  const saved = { x: 0, z: 0, y: 1, yaw: 1, pitch: 0, flying: true, scene: 'air' }
  const below = resumeStop(p, saved, room)
  near(below.foot, 0)
  assert.equal(resumeStop(p, { ...saved, y: 2 }, room), null)
  const above = resumeStop(p, { ...saved, y: 3.6, scene: 'outside', flying: false }, room)
  near(above.foot, 3.6)
  p.go(below)
  p.tick(1, { vertical: -1 })
  near(p.y, p.eye)
  p.go({ x: 1.15, z: 0, altitude: 2.9 })
  assert.equal(p.toggle(), false)
  p.tick(.5, { vertical: -1 })
  near(p.y, 1 + p.eye)
})

test('飞行直达首帧就有对应支撑面，轻按升降可微调，长按可快速爬升', () => {
  const { p, box } = course()
  box(-1, 3.4, -1, 1, 3.6, 1)
  p.go({ x: 0, z: 0, altitude: 6 })
  near(p.foot, 3.6)
  p.tick(.1, { vertical: 1 })
  near(p.y, 6.16)
  p.tick(.1, { vertical: -1 })
  near(p.y, 6)
  p.tick(1, { vertical: 1 })
  assert.ok(p.y > 14)
})

test('跳下屋面时断线，按存档脚下第一块雨棚恢复，拒绝穿墙、越界和串层', () => {
  const { p, box } = course({ x: 0, z: 0, foot: 15 })
  box(-2, 14.9, -1, .35, 15, 1)
  box(.8, 3.8, -1, 6, 4, 1)
  p.tick(.6, { right: 1 })
  assert.ok(p.velocity < 0 && p.foot === 4)
  const saved = { x: p.x, z: p.z, y: p.y - p.eye, yaw: 0, pitch: 0, flying: false, scene: 'porch' }
  const room = q => q.foot === 4 ? 'porch' : 'outside'
  const stop = resumeStop(p, saved, room)
  near(stop.foot, 4)
  for (const props of [{ y: 3.9 }, { y: 52 }, { x: 90 }, { scene: 'outside' }])
    assert.equal(resumeStop(p, { ...saved, ...props }, room), null)
})

test('飞过门槛逐步触发过渡，在跨场景时停止', () => {
  const { p, box } = course({ x: 0, z: 0, altitude: 2.1 })
  box(-1, 0, -1.5, 1, 3, -.5)
  let steps = 0
  p.terrain.transition = (player, x, z) => {
    assert.ok(player.flying && Math.abs(z - player.z) <= player.strideLimit + 1e-8)
    steps++
    if (z < -.9) return true
    player.z = z
    return 'moved'
  }
  p.tick(.5, { forward: 1, run: true })
  assert.ok(steps > 4 && p.z < -.75 && p.z >= -.9)
})
