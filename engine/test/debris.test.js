import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { createEnvironment } from '../src/environment.js'

const litter = Object.freeze([
  Object.freeze([1, 0.012, 2]),
  Object.freeze([2, 0.012, 2, 'receipt']),
  Object.freeze([3, 0.012, 2, 'wrapper']),
  Object.freeze([4, 0.012, 2, 'cap']),
])

test('卷边、热敏票、包装与瓶盖按实际尺寸贴地，材质和接触影合批并可释放', () => {
  const scene = new T.Scene()
  const env = createEnvironment(T, scene, { litter })
  const items = scene.getObjectByName('paper')
  const shadow = scene.getObjectByName('paper-contact')
  assert.equal(scene.getObjectByName('campus-environment').children.length, 2)
  const { geometry: g } = items
  assert.ok(g.attributes.normal.array.every(Number.isFinite))
  assert.ok(g.index.array.every((i) => i < g.attributes.position.count))
  const points = g.attributes.position
  const extents = litter.map(() => new T.Box3())
  const point = new T.Vector3()
  for (let i = 0; i < points.count; i++) {
    point.fromBufferAttribute(points, i)
    extents[Math.round(point.x) - 1].expandByPoint(point)
    assert.ok(Math.abs(point.z - 2) < 0.09)
  }
  for (const [i, box] of extents.entries()) {
    assert.ok(Math.abs(box.min.y - 0.012) < 0.001)
    assert.ok(box.max.y > 0.014 && box.max.y < 0.04)
    const length = box.getSize(point).length()
    assert.ok(i === 3 ? length > 0.04 && length < 0.047 : length > 0.06 && length < 0.22)
  }
  let disposed = 0
  for (const part of [g, items.material, items.material.map, shadow.geometry, shadow.material]) {
    part.addEventListener('dispose', () => disposed++)
  }
  env.dispose()
  assert.equal(disposed, 5)
  assert.equal(scene.children.length, 0)
})

test('雨后纸张伏地，瓶盖尺寸不变，雪埋与融化按整件更新接触影', () => {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const env = createEnvironment(T, scene, { litter })
  const items = scene.getObjectByName('paper')
  const shadow = scene.getObjectByName('paper-contact')
  const dry = items.material.shininess
  const g = items.geometry
  const points = g.attributes.position
  const position = new T.Vector3()
  env.set('summer', 'after')
  assert.ok(items.material.shininess > dry)
  let pressed = 0
  for (let i = 0; i < points.count; i++) {
    items.getVertexPosition(i, position)
    const drop = points.getY(i) - position.y
    if (position.x > 3.5) assert.equal(drop, 0)
    else {
      assert.ok(drop >= 0 && position.y > 0.012)
      if (drop > 0.001) pressed++
    }
  }
  assert.ok(pressed > 10)
  env.transition('winter', 'snow')
  let last = g.index.count
  for (let i = 0; i < 60; i++) {
    env.update(camera, 0.1)
    const count = g.drawRange.count
    assert.ok(count <= last)
    last = count
    const visible = shadow.geometry.drawRange.count / 24
    assert.ok(Number.isInteger(visible))
    assert.equal(count, visible === 4 ? g.index.count : visible * 6 * 4 * 6)
    assert.equal(items.visible, shadow.visible)
  }
  assert.equal(last, 0)
  env.set('spring', 'sunny')
  assert.equal(items.morphTargetInfluences[0], 0)
  assert.equal(items.material.shininess, dry)
  assert.equal(g.drawRange.count, g.index.count)
  env.dispose()
})

test('同一落点的卷叶和表面纹理固定，切季仍保持整片和完整接触影', () => {
  const sites = Array.from({ length: 120 }, (_, i) => [i, 0, i / 2])
  const scenes = [new T.Scene(), new T.Scene()]
  const envs = scenes.map((scene) => createEnvironment(T, scene, { leaves: sites }))
  const [a, b] = scenes.map((s) => s.getObjectByName('leaves'))
  assert.deepEqual(a.geometry.attributes.position.array, b.geometry.attributes.position.array)
  assert.deepEqual(a.material.map.image.data, b.material.map.image.data)
  const contact = scenes[0].getObjectByName('leaves-contact')
  const g = a.geometry
  for (const season of ['winter', 'spring', 'summer', 'autumn']) {
    envs[0].set(season, 'sunny')
    assert.equal(
      g.drawRange.count / g.index.count,
      contact.geometry.drawRange.count / contact.geometry.index.count,
    )
  }
  assert.equal(g.drawRange.count, g.index.count)
  assert.ok(g.attributes.normal.array.every(Number.isFinite))
  for (const env of envs) env.dispose()
})

test('拒绝错误落点和无效种类，避免在原点生成伪造物件', () => {
  const scene = new T.Scene()
  for (const site of [
    [NaN, 0, 0],
    [1, 2],
    [0, 0, 0, 'unknown'],
  ]) {
    assert.throws(() => createEnvironment(T, scene, { litter: [site] }), /杂物落点/)
  }
  assert.equal(scene.children.length, 0)
})
