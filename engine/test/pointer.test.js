import test from 'node:test'
import assert from 'node:assert/strict'
import { createMouseLook } from '../src/pointer.js'

function fixture() {
  const doc = new EventTarget()
  const win = new EventTarget()
  doc.defaultView = win
  doc.pointerLockElement = null
  const log = { requests: 0, exits: 0, clears: 0, moves: [], errors: [], allowed: true }
  const canvas = { ownerDocument: doc, requestPointerLock() { log.requests++ } }
  doc.exitPointerLock = () => { log.exits++ }
  const look = createMouseLook({
    canvas, canLook: () => log.allowed, rotate: (...xy) => log.moves.push(xy),
    clear: () => { log.clears++ }, onError: (error) => log.errors.push(error),
    onChange: (state) => { log.state = state },
  })
  const change = (locked) => {
    doc.pointerLockElement = locked ? canvas : null
    doc.dispatchEvent(new Event('pointerlockchange'))
  }
  const move = () => doc.dispatchEvent(Object.assign(new Event('mousemove'), { movementX: 125, movementY: -75 }))
  const alt = (down) => win.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { key: 'Alt', altKey: down }))
  return { log, look, change, move, alt, doc, win, canvas }
}

test('点击或请求成功都不等于获得锁，只有目标画布真的持有锁才能转向', async () => {
  const { log, look, canvas, doc, move, change } = fixture()
  canvas.requestPointerLock = async () => { log.requests++ }
  look.request()
  look.request()
  await Promise.resolve()
  move()
  assert.equal(log.state, 'waiting')
  assert.equal(log.requests, 1)
  assert.deepEqual(log.moves, [])
  change(true)
  move()
  assert.equal(log.state, 'locked')
  doc.pointerLockElement = null
  move()
  change(false)
  assert.deepEqual(log.moves, [[125, -75]])
  assert.equal(log.state, 'free')
  look.sync()
  assert.equal(log.requests, 1)
})

test('锁定拒绝只上报一次，未锁定不转向，重新点击可以再试', async () => {
  const { canvas, doc, move, log, look, change } = fixture()
  canvas.requestPointerLock = () => Promise.reject(new Error('denied'))
  look.request()
  doc.dispatchEvent(new Event('pointerlockerror'))
  await Promise.resolve()
  move()
  assert.equal(log.errors.length, 1)
  assert.equal(log.state, 'free')
  assert.deepEqual(log.moves, [])
  canvas.requestPointerLock = () => change(true)
  look.request()
  assert.equal(look.active(), true)
})

test('锁定不可用时保留光标，不允许窗口内的无锁环视', () => {
  const { canvas, move, look, log } = fixture()
  delete canvas.requestPointerLock
  look.request()
  move()
  assert.equal(log.errors.length, 1)
  assert.equal(look.engaged, false)
  assert.deepEqual(log.moves, [])
})

test('快速松开 Alt 先等主动解锁完成，菜单暂停和系统解锁不混淆', () => {
  const { look, log, alt, change, move } = fixture()
  look.request()
  change(true)
  alt(true)
  assert.equal(log.state, 'alt')
  alt(false)
  move()
  assert.equal(log.requests, 1)
  change(false)
  assert.equal(log.requests, 2)
  change(true)
  log.allowed = false
  look.sync()
  change(false)
  assert.equal(log.state, 'paused')
  move()
  log.allowed = true
  look.sync()
  change(true)
  assert.equal(log.requests, 3)
  change(false)
  assert.equal(look.engaged, false)
  assert.deepEqual(log.moves, [])
})

test('失焦、后台和销毁均交还迟到的锁，不残留事件或按键', () => {
  for (const cause of ['blur', 'hidden', 'dispose']) {
    const { look, log, doc, win, change, move } = fixture()
    look.request()
    if (cause === 'blur') win.dispatchEvent(new Event('blur'))
    if (cause === 'hidden') {
      doc.hidden = true
      doc.dispatchEvent(new Event('visibilitychange'))
    }
    if (cause === 'dispose') look.dispose()
    change(true)
    move()
    change(false)
    assert.equal(log.clears, 1)
    assert.equal(log.exits, 1)
    assert.equal(look.engaged, false)
    assert.deepEqual(log.moves, [])
  }
})
