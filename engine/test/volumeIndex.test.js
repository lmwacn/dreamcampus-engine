import assert from 'node:assert/strict'
import test from 'node:test'
import { volumeIndex } from '../src/volumeIndex.js'

function at(index, x, z) {
  const hits = []
  index.query(x, z, (...hit) => hits.push(hit))
  return hits
}

test('同一位置保留多个楼层、桥下净空及降落标记，边缘按半径跨格查询', () => {
  const index = volumeIndex({ cell: 2, radius: .25 })
  index.box(-2, 3, -2, 2, 3.2, 2)
  index.box(-3, 6, -3, 3, 7, 3, false)
  assert.deepEqual(at(index, -2.24, 2.1), [[3, 3.2, true], [6, 7, false]])
  assert.deepEqual(at(index, 2.26, 0), [[6, 7, false]])
  assert.deepEqual(at(index, 4, 0), [])
  assert.throws(() => index.box(-2, 1, 2, 2, 0, 2))
})

test('斜屋面取人物占地内的上下界，包围盒空角不封死', () => {
  const index = volumeIndex({ radius: .25 })
  const v = { x: 0, y: 1, z: 0 }
  index.triangle(v, { x: 4, y: 5, z: 0 }, { x: 0, y: 1, z: 4 })
  v.y = 4
  assert.deepEqual(at(index, 1, 1), [[1.75, 2.25, true]])
  assert.deepEqual(at(index, 2, 2), [[2.75, 3.25, true]])
  assert.deepEqual(at(index, 3, 3), [])
})

test('垂直和水平薄片均参与碰撞，面外的上层开口仍可通过', () => {
  const index = volumeIndex()
  index.triangle({ x: 0, y: 0, z: 0 }, { x: 0, y: 4, z: 0 }, { x: 0, y: 0, z: 4 }, false, .25)
  index.triangle({ x: 0, y: 6, z: 0 }, { x: 4, y: 6, z: 0 }, { x: 0, y: 6, z: 4 }, true, 0)
  assert.deepEqual(at(index, .2, 2), [[0, 2.25, false], [6, 6, true]])
  assert.deepEqual(at(index, -.2, 2), [[0, 2.25, false]])
})
