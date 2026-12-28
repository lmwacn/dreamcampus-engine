import test from 'node:test'
import assert from 'node:assert/strict'
import { listenToTrees, bindCampusSound } from '../src/acoustics.js'

test('最近的树冠随位置和尺度变化，站定环顾不需要重查全校', () => {
  const trees = listenToTrees([[4,0,0,8,2], [23,0,0,9,4]])
  const initial = trees({ x: 0, z: 0 })
  assert.equal(initial.x, 4)
  assert.equal(trees({ x: .37, z: .1 }), initial)
  assert.equal(trees({ x: 17, z: 1 }).x, 23)
  assert.equal(trees({ x: 91, z: 41 }), undefined)
  assert.equal(listenToTrees([])({ x: 0, z: 0 }), undefined)
})

test('初始化时清除浏览器恢复的复选框状态，不自动取得音频上下文', async () => {
  const input = new EventTarget()
  input.checked = true
  const sound = bindCampusSound(input, assert.fail)
  assert.equal(input.checked, false)
  assert.equal(sound.enabled, false)
  await sound.dispose()
})
