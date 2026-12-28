import test from 'node:test'
import assert from 'node:assert/strict'
import { createControls } from '../src/controls.js'

function keyboard(frame = {}) {
  const win = Object.assign(new EventTarget(), frame)
  const hint = {}
  const doc = Object.assign(new EventTarget(), { defaultView: win })
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: doc, focus() {}, classList: { remove() {} },
  })
  const moves = []
  const player = { turn: (x, y) => moves.push([x, y]), tick() {} }
  const log = { turned: 0, interrupted: 0, allowed: true, zoom: 1 }
  const controls = createControls({
    canvas, root: { dataset: {}, classList: { toggle() {} } }, hint,
    stick: Object.assign(new EventTarget(), { firstElementChild: { style: {} } }),
    up: new EventTarget(), down: new EventTarget(), fly: new EventTarget(),
    getPlayer: () => player, getZoom: () => log.zoom, canMove: () => log.allowed,
    actions: { turned: () => log.turned++, interrupt: () => log.interrupted++ },
    invalidate() {},
  })
  function key(code, down = true, extra = {}) {
    const event = new Event(down ? 'keydown' : 'keyup', { cancelable: true })
    win.dispatchEvent(Object.assign(event, { code }, extra))
    return event.defaultPrevented
  }
  return { log, win, doc, canvas, hint, controls, moves, key, player }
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

test('在线沙箱中点击聚焦后可低头，独立窗口和普通嵌入页仍请求锁定', (t) => {
  const opaque = { self: {}, top: {}, origin: 'null', location: { protocol: 'https:' } }
  for (const frame of [opaque, { ...opaque, top: opaque.self }, { ...opaque, origin: 'https://school.test' }]) {
    const { controls, moves, key, canvas, hint } = keyboard(frame)
    t.after(() => controls.dispose())
    let focus = 0, requests = 0
    canvas.focus = () => focus++
    canvas.requestPointerLock = () => requests++
    canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0, pointerType: 'mouse' }))
    assert.equal(focus, 1)
    assert.equal(requests, frame === opaque ? 0 : 1)
    if (frame === opaque) assert.match(hint.textContent, /K 低头/)
    key('KeyK')
    controls.tick(.1)
    assert.equal(moves[0][1], -1.35 * .1)
  }
})
