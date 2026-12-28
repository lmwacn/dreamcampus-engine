import test from 'node:test'
import assert from 'node:assert/strict'
import { campusBoundary } from '../src/walker.js'

const outline = [[0, 0], [5, 0], [5, 4], [2, 4], [2, 8], [0, 8]]
test('凹校界的边界点和拐角均可达，外扩沿线段计算', () => {
  for (const vertices of [outline, [...outline].reverse(), [...outline, outline[0]]]) {
    const { inside, contains, atFence, bounds } = campusBoundary({ outline: vertices, margin: 1 })
    assert.deepEqual(bounds, [-1, 6, -1, 9])
    for (const p of vertices) assert.ok(inside(...p) && atFence(...p))
    assert.ok(inside(1, 7) && inside(5, 2))
    assert.ok(!inside(3, 5) && contains(3, 5))
    assert.ok(!contains(3.01, 5.01))
    assert.ok(contains(-.6, -.8) && !contains(-.7, -.8))
    assert.ok(atFence(2.31, 6) && !atFence(2.33, 6))
    assert.ok(!contains(NaN, 2) && !contains(0, Infinity))
  }
})
test('校门附加街区独立于沿墙距离，保留斜边和原始围墙', () => {
  const { bounds, contains, inside, atFence } = campusBoundary({
    outline, margin: 1, extensions: [[[2, 0], [4, 0], [3, -6]], [[5, 1], [8, 1], [8, 3], [5, 3]]],
  })
  assert.deepEqual(bounds, [-1, 8, -6, 9])
  assert.ok(contains(3, -6) && contains(8, 3) && contains(3.5, -3))
  assert.ok(!contains(3.51, -3) && !contains(8.01, 2) && !contains(7, 4))
  assert.ok(!inside(3, -1) && atFence(3, 0) && !atFence(8, 2))
})
test('无扩展时只允许在校界内，拒绝退化或非有限坐标', () => {
  assert.equal(campusBoundary({ outline }).contains(1, -.01), false)
  for (const points of [[], [[1, 1], [1, 2], [1, 3]], [[NaN, 0], ...outline]])
    assert.throws(() => campusBoundary({ outline: points }), /多边形/)
  assert.throws(() => campusBoundary({ outline, margin: -1 }), /距离/)
})
