import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three'
import { createAvatar } from '../src/multiplayer/avatar.js'

const color = '#158466'
const pose = { x: 12, y: 3, z: -7, yaw: Math.PI / 2, action: 'idle' }

function part(mesh, index) {
  const matrix = new T.Matrix4()
  mesh.getMatrixAt(index, matrix)
  return new T.Vector3().setFromMatrixPosition(matrix)
}

test('火柴人以脚底定位，向右转 90° 后朝 +X，颜色来自玩家且各部件分批绘制', () => {
  const { group, update, dispose } = createAvatar(T, color)
  const height = update(pose, 0)
  assert.equal(group.children.length, 3)
  const [balls, rods] = group.children
  assert.ok(balls.isInstancedMesh && rods.isInstancedMesh)
  assert.deepEqual(group.position.toArray(), [12, 3, -7])
  const forward = new T.Vector3(0, 0, -1).applyQuaternion(group.quaternion)
  assert.ok(forward.distanceTo(new T.Vector3(1, 0, 0)) < 1e-6)
  assert.ok(Math.abs(height - 1.8) < 1e-6)
  const headColor = new T.Color()
  balls.getColorAt(0, headColor)
  assert.equal(headColor.getHexString(), color.slice(1))
  const version = balls.instanceMatrix.version
  update({ ...pose, z: 4 }, .016)
  assert.equal(group.position.z, 4)
  assert.equal(balls.instanceMatrix.version, version)
  dispose()
})

test('八种动作衔接过程中脚底不穿地，支撑腿落地，两段腿长保持一致', () => {
  const { group, update, dispose } = createAvatar(T, color)
  const [balls, rods, shade] = group.children
  const m = new T.Matrix4()
  const heights = {}
  for (const action of ['idle', 'walk', 'run', 'jump', 'fly', 'sit', 'crouch', 'wave']) {
    for (let frame = 0; frame < 90; frame++) {
      const h = update({ ...pose, action }, 1 / 60)
      heights[action] = h
      assert.ok(h > .98 && h < 1.82)
      assert.ok(Math.abs(part(balls, 0).y + .222 - h) < 1e-6)
      for (const mesh of [balls, rods]) {
        assert.ok(mesh.instanceMatrix.array.every(Number.isFinite))
      }
      const airborne = action === 'jump' || action === 'fly'
      assert.equal(shade.visible, !airborne)
      let lowest = Infinity
      for (let i = 0; i < balls.count; i++) {
        balls.getMatrixAt(i, m)
        lowest = Math.min(lowest, m.elements[13] - m.elements[5])
      }
      assert.ok(lowest >= -1e-6, action)
      if (!airborne && frame > 32) assert.ok(lowest < 1e-6, action)
      // 每侧最后两根杆依次为大腿和小腿。
      for (const i of [5, 6, 9, 10]) {
        rods.getMatrixAt(i, m)
        const length = new T.Vector3().setFromMatrixColumn(m, 1).length()
        assert.ok(Math.abs(length - .4) < .003, action + ' 腿长 ' + length)
      }
    }
  }
  assert.ok(heights.sit < heights.crouch && heights.crouch < heights.idle)
  dispose()
})

test('行走交替迈步，挥手只抬右臂，约 2.2 秒后自动收回', () => {
  const avatar = createAvatar(T, color)
  const { group, update, dispose } = avatar
  const [balls] = group.children
  const walk = { ...pose, action: 'walk' }
  update(walk, Math.PI / 20)
  assert.equal(avatar.animating, true)
  assert.ok(part(balls, 7).y > part(balls, 13).y)
  update(walk, Math.PI / 10)
  assert.ok(part(balls, 7).y < part(balls, 13).y)
  const wave = { ...pose, action: 'wave' }
  update(wave, .6)
  const wrist = part(balls, 11)
  assert.ok(wrist.y > 1.4 && part(balls, 5).y < .9)
  let travel = 0
  for (let i = 0; i < 30; i++) {
    update(wave, 1 / 60)
    travel = Math.max(travel, wrist.distanceTo(part(balls, 11)))
  }
  assert.ok(travel > .14)
  update(wave, 1.1)
  assert.ok(part(balls, 11).y < .9)
  assert.equal(avatar.animating, false)
  update({ ...pose, action: 'sit' }, .016)
  assert.equal(avatar.animating, true)
  update({ ...pose, action: 'sit' }, .5)
  assert.equal(avatar.animating, false)
  dispose()
})

test('离场只释放本人的实例缓冲，最后一人离开时释放共享的几何和材质', () => {
  const avatar = createAvatar(T, color), peer = createAvatar(T, '#2879cd')
  const scene = new T.Scene()
  scene.add(avatar.group, peer.group)
  const shared = new Set(), instances = new Set()
  for (const [i, mesh] of avatar.group.children.entries()) {
    assert.equal(mesh.geometry, peer.group.children[i].geometry)
    shared.add(mesh.material).add(mesh.geometry)
    if (mesh.isInstancedMesh) instances.add(mesh)
  }
  for (const resources of [shared, instances]) {
    for (const item of resources) item.addEventListener('dispose', () => resources.delete(item))
  }
  avatar.dispose()
  avatar.dispose()
  assert.equal(instances.size, 0)
  assert.equal(shared.size, 5)
  assert.deepEqual(scene.children, [peer.group])
  assert.ok(Math.abs(peer.update(pose, 0) - 1.8) < 1e-6)
  peer.dispose()
  assert.equal(shared.size, 0)
})
