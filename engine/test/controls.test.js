import test from 'node:test'
import assert from 'node:assert/strict'
import { createControls } from '../src/controls.js'

function keyboard(frame = {}, options = {}) {
  const win = Object.assign(new EventTarget(), { innerHeight: 770 }, frame)
  const hint = {}
  const doc = Object.assign(new EventTarget(), { defaultView: win })
  const captured = new Set()
  const log = { turned: 0, interrupted: 0, allowed: true, zoom: 1, requests: 0, taps: 0 }
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: doc, focus() {}, classList: { add() {}, remove() {} },
    requestPointerLock() { log.requests++ },
    setPointerCapture(id) { captured.add(id) },
    hasPointerCapture(id) { return captured.has(id) },
    releasePointerCapture(id) { captured.delete(id) },
    ...options,
  })
  const moves = []
  const player = { turn: (x, y) => moves.push([x, y]), tick() {} }
  const controls = createControls({
    canvas, root: { dataset: {}, classList: { toggle() {} } }, hint,
    stick: Object.assign(new EventTarget(), { firstElementChild: { style: {} } }),
    up: new EventTarget(), down: new EventTarget(), fly: new EventTarget(),
    getPlayer: () => player, getZoom: () => log.zoom, canMove: () => log.allowed,
    actions: { turned: () => log.turned++, interrupt: () => log.interrupted++, tap: () => log.taps++ },
    notify(message) { log.message = message },
    invalidate() {},
  })
  function key(code, down = true, extra = {}) {
    const event = new Event(down ? 'keydown' : 'keyup', { cancelable: true })
    win.dispatchEvent(Object.assign(event, { code }, extra))
    return event.defaultPrevented
  }
  function mouse(type, x = 0, y = 0, extra = {}) {
    canvas.dispatchEvent(Object.assign(new Event('pointer' + type), {
      pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, button: 0, buttons: 1, ...extra,
    }))
  }
  return { log, win, doc, canvas, hint, controls, moves, key, player, mouse, captured }
}

test('没有鼠标锁也能低头看地面，转身与抬头共用变焦比例，不打断导览', (t) => {
  const { controls, moves, key, log } = keyboard()
  t.after(() => controls.dispose())
  log.zoom = 2
  assert.ok(key('KeyK'))
  key('BracketRight')
  controls.tick(.1)
  assert.deepEqual(moves, [[1.6 * .1 / 2, -1.35 * .1 / 2]])
  key('BracketRight', false)
  key('KeyI')
  controls.tick(.1)
  assert.equal(moves.length, 1)
  key('KeyK', false)
  controls.tick(.04)
  assert.deepEqual(moves[1], [0, 1.35 * .04 / 2])
  assert.equal(log.turned, 2)
  assert.equal(log.interrupted, 0)
})

test('输入昵称和聊天期间清空走动、转向及快捷键，退出后不沿用旧按键', (t) => {
  const { controls, moves, key, log, player } = keyboard()
  t.after(() => controls.dispose())
  const steps=[]
  player.tick=(dt,commands)=>steps.push(commands)
  key('KeyW')
  assert.ok(controls.moving)
  key('KeyI')
  controls.setPaused(true)
  assert.equal(controls.moving,false)
  assert.equal(key('BracketLeft'), false)
  assert.equal(key('KeyW'), false)
  assert.equal(key('KeyF'), false)
  controls.tick(.1)
  // 打开聊天不能让正在跳跃的玩家悬空，仍以零输入推进物理。
  assert.deepEqual(steps,[{forward:0,right:0,vertical:0,run:false}])
  controls.setPaused(false)
  controls.tick(.1)
  assert.equal(log.interrupted, 1)
  assert.deepEqual(moves, [])
  assert.ok(key('BracketLeft'))
  controls.tick(.1)
  assert.equal(moves.length, 1)
})

test('组合输入、编辑文字和面板不转头，失焦、隐藏和切换机位释放俯仰键', (t) => {
  const { controls, moves, key, win, doc, log } = keyboard()
  t.after(() => controls.dispose())
  for (const k of ['ctrlKey', 'metaKey', 'altKey', 'isComposing']) {
    assert.equal(key('KeyK', true, { [k]: true }), false)
  }
  win.closest = () => true
  assert.equal(key('KeyI'), false)
  win.closest = () => false
  log.allowed = false
  assert.equal(key('KeyK'), false)
  log.allowed = true
  controls.tick(.1)
  key('KeyK')
  win.dispatchEvent(new Event('blur'))
  controls.tick(.1)
  key('KeyI')
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  doc.hidden = false
  controls.tick(.1)
  key('KeyK')
  controls.clear()
  controls.tick(.1)
  assert.deepEqual(moves, [])
})

const opaque = { self: {}, top: {}, origin: 'null', location: { protocol: 'https:' } }

test('在线沙箱中点击聚焦后可低头，独立窗口和普通嵌入页仍请求锁定', (t) => {
  for (const frame of [opaque, { ...opaque, top: opaque.self }, { ...opaque, origin: 'https://school.test' }]) {
    const { controls, moves, key, canvas, hint, mouse, log } = keyboard(frame)
    t.after(() => controls.dispose())
    let focus = 0
    canvas.focus = () => focus++
    mouse('down')
    mouse('up')
    assert.equal(focus, 1)
    assert.equal(log.requests, frame === opaque ? 0 : 1)
    assert.equal(log.taps, 0)
    if (frame === opaque) assert.match(hint.textContent, /拖动环视/)
    key('KeyK')
    controls.tick(.1)
    assert.equal(moves[0][1], -1.35 * .1)
  }
})

test('受限预览和缺少锁定接口的网页可边走边拖动，松手不触发点地行走', (t) => {
  const sandbox = { ...opaque, origin: 'https://school.test',
    frameElement: { hasAttribute: () => true, sandbox: { contains: () => false } } }
  for (const fixture of [keyboard(opaque), keyboard(sandbox), keyboard({}, { requestPointerLock: undefined })]) {
    const { controls, moves, key, mouse, log, captured } = fixture
    t.after(() => controls.dispose())
    log.zoom = 2
    key('KeyW')
    mouse('move', 100, 300)
    mouse('down', 200, 200)
    assert.ok(captured.has(1))
    mouse('move', 250, 175)
    mouse('up', 250, 175)
    mouse('move', 100, 300)
    assert.ok(controls.moving)
    assert.deepEqual(moves, [[-.1, -.05]])
    assert.equal(captured.size, 0)
    assert.equal(log.turned, 1)
    assert.equal(log.taps, 0)
    assert.equal(log.requests, 0)
    assert.equal(log.message, undefined)
  }
})

test('失焦、取消、松键、打开面板和暂停都中止拖动，恢复后不会跳转视角', (t) => {
  const { controls, moves, mouse, captured, canvas, win, key } = keyboard(opaque)
  t.after(() => controls.dispose())
  for (const stop of [() => win.dispatchEvent(new Event('blur')), () => canvas.dispatchEvent(new Event('blur')),
    () => mouse('cancel'), () => mouse('move', 40, 5, { buttons: 0 }), () => key('Escape'),
    () => controls.clear(), () => { controls.setPaused(true); controls.setPaused(false) }]) {
    mouse('down')
    assert.ok(captured.has(1))
    stop()
    assert.equal(captured.size, 0)
    mouse('move', 40, 10)
  }
  for (const extra of [{ altKey: true }, { button: 2 }]) {
    mouse('down', 0, 0, extra)
    mouse('move', 30, 10)
  }
  assert.deepEqual(moves, [])
})

test('锁定被拒后拖动不重复申请，内嵌窗口不再请求，普通网页可单击重试', (t) => {
  for (const embedded of [true, false]) {
    const { controls, doc, moves, mouse, log, hint } = keyboard(embedded ? { self: {}, top: {} } : {})
    t.after(() => controls.dispose())
    mouse('down')
    doc.dispatchEvent(new Event('pointerlockerror'))
    mouse('up')
    assert.match(hint.textContent, /拖动环视/)
    mouse('down')
    mouse('move', 100, 20)
    mouse('up', 100, 20)
    assert.equal(moves.length, 1)
    assert.equal(log.requests, 1)
    mouse('down')
    mouse('up')
    assert.equal(log.requests, embedded ? 1 : 2)
  }
})
