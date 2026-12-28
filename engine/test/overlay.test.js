import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { overlayDepth } from '@dreamcampus/engine/overlay'
import { scatter } from '../src/debris.js'

test('铺装、标线、接触影和碎物分层，斜视时仍保持顺序', () => {
  for (const fixed of [false, true]) {
    const layers = ['surface', 'paint', 'contact', 'debris'].map(layer => overlayDepth(layer, { fixed }))
    assert.ok(layers.every(m => m.polygonOffset))
    assert.deepEqual(layers.map(m => m.polygonOffsetFactor), fixed ? [0, 0, 0, 0] : [-.1, -.2, -.3, -.4])
    assert.deepEqual(layers.map(m => m.polygonOffsetUnits), fixed ? [-2, -4, -6, -8] : [-3, -6, -9, -12])
  }
  for (const layer of ['toString', '__proto__', undefined, null, ['paint']])
    assert.throws(() => overlayDepth(layer), RangeError)
  assert.throws(() => overlayDepth('paint', { fixed: 'false' }), TypeError)
})

test('在专用面漆上启用偏移，不改变原路面或材质的深度写入和混合', () => {
  const road = new T.MeshStandardMaterial()
  const paint = road.clone()
  paint.setValues(overlayDepth('paint'))
  assert.equal(road.polygonOffset, false)
  assert.ok(paint.polygonOffset && paint.depthTest && paint.depthWrite && !paint.transparent)
  const group = new T.Group()
  scatter(T, group, [[0, 0, 0]], true)
  const shadow = group.getObjectByName('leaves-contact').material
  const leaf = group.getObjectByName('leaves').material
  assert.ok(shadow.transparent && !shadow.depthWrite && shadow.depthTest)
  assert.ok(leaf.alphaTest && leaf.depthWrite && leaf.depthTest)
  assert.ok(leaf.polygonOffsetUnits < shadow.polygonOffsetUnits)
  assert.ok(shadow.polygonOffsetUnits < paint.polygonOffsetUnits)
})
