import { createMouseLook } from './pointer.js'

const movementKeys = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight',
  'BracketLeft', 'BracketRight', 'KeyI', 'KeyK',
])
const hints = {
  free: '点击画面锁定鼠标',
  waiting: '等待锁定鼠标',
  locked: '按住 Alt 显示鼠标 · Esc 退出',
  alt: '松开 Alt 继续环视',
  paused: '环视已暂停',
}

// 所有校园共用键位和手势。场景只传入动作，不再各自注册同一批浏览器事件。
export function createControls({
  canvas, root, hint, stick, up, down, fly, verticalHint, getPlayer, canMove: allowMovement, canLook: allowLook = allowMovement,
  actions, getZoom, setZoom, invalidate, notify, onFlightChange,
  dragLook = false, takeoffHint = '上方空间不足，请挪到宽敞处起飞',
}) {
  const win = canvas.ownerDocument.defaultView
  let paused = false
  const canMove = () => !paused && allowMovement()
  const canLook = () => !paused && allowLook()
  // 跨域沙箱看不到宿主的权限列表。不透明来源的预览直接用拖动，普通网页保留原生锁定。
  const embedded = win.self !== win.top
  const frame = win.frameElement
  const restricted = embedded && (win.origin === 'null' ||
    (frame?.hasAttribute('sandbox') && !frame.sandbox.contains('allow-pointer-lock')))
  let mouseMode = dragLook || restricted || !canvas.requestPointerLock ? 'drag' : 'lock'
  const listeners = new AbortController()
  const events = { signal: listeners.signal }
  const keys = new Set()
  const climb = new Map()
  const drags = new Map()
  let stickId = null, stickX = 0, stickY = 0

  function resetStick() {
    stickId = null
    stickX = stickY = 0
    stick.firstElementChild.style.transform = ''
  }
  function endDrag(id) {
    if (!drags.delete(id)) return
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
    if (!drags.size) canvas.classList.remove('grab')
  }
  function cancelMouseDrag() {
    for (const [id, drag] of drags) if (drag.type === 'mouse') endDrag(id)
  }
  function clear() {
    keys.clear()
    climb.clear()
    for (const id of drags.keys()) endDrag(id)
    resetStick()
  }
  function turn(dx, dy, speed) {
    getPlayer().turn(dx * speed / getZoom(), dy * speed / getZoom())
    actions.turned?.()
    invalidate()
  }
  function zoom(factor) {
    setZoom(Math.min(2, Math.max(0.76, getZoom() * factor)))
    invalidate()
  }
  function mouseHint(state) {
    if (mouseMode === 'lock') {
      delete root.dataset.dragLook
      hint.textContent = hints[state]
    } else {
      root.dataset.dragLook = ''
      hint.textContent = mouseMode === 'retry' ? '按住左键拖动环视 · 点击重试锁定' : '按住左键拖动环视'
    }
  }
  const look = createMouseLook({
    canvas, canLook, clear,
    rotate: (dx, dy) => turn(dx, -dy, 0.0023),
    onChange(state) {
      root.classList.toggle('looking', state === 'locked')
      root.dataset.pointer = state === 'locked' ? 'locked' : 'free'
      if (state === 'locked') mouseMode = 'lock'
      mouseHint(state)
    },
    onError(error) {
      console.warn('鼠标未锁定', error)
      // 普通网页有时只会短暂拒绝锁定。允许单击重试，拖动时不重复申请。
      mouseMode = embedded || !canvas.requestPointerLock ? 'drag' : 'retry'
      mouseHint('free')
      notify(hint.textContent)
    },
  })

  function syncFlight() {
    const { flying, landing } = getPlayer()
    const label = landing ? '取消降落' : flying ? '降落' : '飞行'
    climb.clear()
    fly.setAttribute('aria-pressed', String(flying))
    fly.setAttribute('aria-label', label)
    fly.title = label + ' (F)'
    verticalHint.innerHTML = flying ? '<kbd>E</kbd> 升 <kbd>Q</kbd> 降' : '<kbd>空格</kbd> 跳跃'
    down.hidden = !flying
    up.setAttribute('aria-label', flying ? '上升' : '跳跃')
    onFlightChange?.(flying, label)
    invalidate()
  }
  function toggleFlight() {
    if (!canMove()) return
    const player = getPlayer()
    const changed = player.toggle((reason) => {
      if (reason === 'landing') notify('这里无法站稳，请移到平坦处降落')
      else if (reason === 'inside') notify('请先回到楼外，在开阔处起飞')
      else notify(takeoffHint)
    })
    if (!changed) return
    actions.interrupt?.()
    syncFlight()
    canvas.focus()
    if (player.landing) notify('降落中 · 再次切换飞行可取消')
    else notify(win.matchMedia('(pointer:coarse)').matches
      ? '长按箭头升降' : '飞行中 · E 上升，Q 下降')
  }
  fly.addEventListener('click', toggleFlight, events)
  const shortcuts = {
    KeyF: toggleFlight, KeyM: actions.map, KeyL: actions.directory,
    KeyH: actions.hud, KeyP: actions.photo, KeyR: actions.reset, KeyB: actions.leave,
    Equal: () => zoom(1.14), NumpadAdd: () => zoom(1.14),
    Minus: () => zoom(1 / 1.14), NumpadSubtract: () => zoom(1 / 1.14),
    Escape() {
      if (actions.closeMenu?.()) return
      if (look.engaged) look.release()
      else actions.escape?.()
    },
  }
  function jump() {
    actions.interrupt?.()
    getPlayer().jump()
    invalidate()
  }
  win.addEventListener('keydown', (e) => {
    if (e.key === 'Alt' || e.code === 'Escape') cancelMouseDrag()
    if (!canMove() || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.target.isContentEditable ||
        e.target.closest?.('input, textarea, select')) return
    const shortcut = shortcuts[e.code]
    if (!shortcut && !movementKeys.has(e.code)) return
    if (e.code === 'Space' && e.target.closest?.('button') && !look.active() &&
        e.target.matches(':focus-visible')) return
    e.preventDefault()
    if (e.repeat) return
    if (shortcut) return shortcut()
    canvas.focus()
    if (!getPlayer().flying) {
      if (e.code === 'KeyE') return actions.interact?.()
      if (e.code === 'Space') return jump()
    }
    if (/^Key[WASD]$|^Arrow/.test(e.code)) actions.interrupt?.()
    keys.add(e.code)
  }, events)
  win.addEventListener('keyup', (e) => keys.delete(e.code), events)

  canvas.addEventListener('wheel', (e) => {
    if (!canMove()) return
    e.preventDefault()
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? win.innerHeight : 1)
    zoom(Math.exp(-delta * 0.001))
  }, { ...events, passive: false })

  function gap() {
    const [a, b] = drags.values()
    return Math.max(4, Math.hypot(a.x - b.x, a.y - b.y))
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !canMove()) return
    canvas.focus({ preventScroll: true })
    if (e.pointerType === 'mouse') {
      if (e.altKey || look.altHeld || !canLook() || actions.restore?.()) return
      if (look.active()) return actions.primary?.()
      if (mouseMode === 'lock') return look.request()
    }
    // 鼠标和触屏共用拖动灵敏度，混合输入不能组成双指缩放。
    if (drags.size && drags.values().next().value.type !== e.pointerType) return
    canvas.setPointerCapture(e.pointerId)
    drags.set(e.pointerId, { type: e.pointerType, x: e.clientX, y: e.clientY, travel: 0, start: e.timeStamp })
    if (drags.size > 1) for (const drag of drags.values()) drag.travel = Infinity
    canvas.classList.add('grab')
  }, events)
  canvas.addEventListener('pointermove', (e) => {
    const drag = drags.get(e.pointerId)
    if (!drag) return
    if (!canMove() || (drag.type === 'mouse' && (!(e.buttons & 1) || e.altKey || !canLook()))) return endDrag(e.pointerId)
    const before = drags.size === 2 ? gap() : 0
    const dx = drag.x - e.clientX, dy = e.clientY - drag.y
    drag.travel += Math.abs(dx) + Math.abs(dy)
    drag.x = e.clientX
    drag.y = e.clientY
    if (before) zoom(gap() / before)
    else if (drags.size === 1 && (dx || dy)) turn(dx, dy, 3.08 / Math.max(510, win.innerHeight))
  }, events)
  canvas.addEventListener('pointerup', (e) => {
    const drag = drags.get(e.pointerId)
    if (!drag) return
    endDrag(e.pointerId)
    if (drag.travel >= 5 || e.timeStamp - drag.start >= 500 || !canMove()) return
    if (drag.type === 'mouse') {
      if (mouseMode === 'retry' && !e.altKey) look.request()
    } else if (!actions.restore?.()) actions.tap?.(e)
  }, events)
  canvas.addEventListener('pointercancel', (e) => endDrag(e.pointerId), events)
  canvas.addEventListener('lostpointercapture', (e) => endDrag(e.pointerId), events)
  canvas.addEventListener('blur', cancelMouseDrag, events)

  function steer(e) {
    if (stickId !== e.pointerId) return
    const box = stick.getBoundingClientRect()
    const radius = box.width * 0.328
    const dx = e.clientX - box.left - box.width / 2
    const dy = e.clientY - box.top - box.height / 2
    const scale = Math.max(radius, Math.hypot(dx, dy))
    stickX = dx / scale
    stickY = dy / scale
    stick.firstElementChild.style.transform = 'translate(' + stickX * radius + 'px,' + stickY * radius + 'px)'
  }
  stick.addEventListener('pointerdown', (e) => {
    if (stickId != null || e.button !== 0 || !canMove()) return
    actions.interrupt?.()
    stickId = e.pointerId
    stick.setPointerCapture(stickId)
    steer(e)
  }, events)
  stick.addEventListener('pointermove', steer, events)
  stick.addEventListener('lostpointercapture', (e) => {
    if (stickId === e.pointerId) resetStick()
  }, events)
  for (const [button, direction] of [[up, 1], [down, -1]]) {
    button.addEventListener('pointerdown', (e) => {
      if (!canMove() || e.button !== 0) return
      button.setPointerCapture(e.pointerId)
      if (getPlayer().flying) climb.set(e.pointerId, direction)
      else if (direction === 1) jump()
    }, events)
    button.addEventListener('lostpointercapture', (e) => climb.delete(e.pointerId), events)
  }

  const hit = (a, b) => Number(keys.has(a) || keys.has(b))
  const forward = () => hit('KeyW', 'ArrowUp') - hit('KeyS', 'ArrowDown') - stickY
  const right = () => hit('KeyD', 'ArrowRight') - hit('KeyA', 'ArrowLeft') + stickX
  function tick(dt) {
    // 输入框只锁定操作。已按下的键和摇杆已清空，跳跃、落地和起降仍须继续。
    if (!allowMovement()) return
    const player = getPlayer()
    const flying = player.flying
    const rotation = hit('BracketRight') - hit('BracketLeft')
    const pitch = hit('KeyI') - hit('KeyK')
    if (rotation || pitch) turn(rotation * 1.6, pitch * 1.35, dt)
    let vertical = hit('KeyE', 'Space') - hit('KeyQ')
    for (const direction of climb.values()) vertical += direction
    const changed = player.tick(dt, {
      forward: forward(), right: right(),
      vertical: Math.sign(vertical),
      run: Boolean(hit('ShiftLeft', 'ShiftRight') || Math.hypot(stickX, stickY) > 0.9),
    })
    if (flying !== player.flying) syncFlight()
    else if (changed) invalidate()
  }
  return {
    look, clear, tick, syncFlight, zoom,
    get moving() { return !!(forward() || right()) },
    // 聊天或填写名字时暂停输入，同时保留用户原本的锁鼠意图。
    setPaused(value) {
      paused = value
      if (paused) clear()
      look.sync()
    },
    dispose() {
      listeners.abort()
      look.dispose()
    },
  }
}

// 使用标准工具栏的校园只需要连接渲染和面板，扩展场景也可单独调用 createControls。
export function bindWalkToolbar({ player, camera, getZoom, setZoom, notify, invalidate,
  toggleHud, hideTimes, takeoffHint }) {
  const $ = (id) => document.getElementById(id)
  const standalone = window.self !== window.top && document.documentElement.dataset.standalone
  if (standalone) {
    $('standalone').href = standalone
    $('standalone').hidden = false
  }
  return createControls({
    root: document.documentElement, hint: $('lookHint'), canvas: $('scene'),
    fly: $('fly'), stick: $('stick'), up: $('up'), down: $('down'),
    dragLook: !!standalone, notify, invalidate, verticalHint: $('vert'), takeoffHint,
    getPlayer: () => player,
    canMove: () => !$('modal').open,
    canLook: () => !$('modal').open && $('times').hidden,
    getZoom,
    setZoom(value) {
      setZoom(value)
      camera.zoom = value
      camera.updateProjectionMatrix()
    },
    actions: {
      closeMenu() {
        if ($('times').hidden) return false
        hideTimes()
        return true
      },
      restore() {
        if (!$('hud').inert) return false
        toggleHud()
        return true
      },
      hud: toggleHud,
      photo: () => $('photo').click(),
      reset: () => $('home').click(),
      map: () => $('map').click(),
      directory: () => ($('roomsTab') || $('map')).click(),
    },
  })
}

export function capturePhoto(canvas, render, image, save, filename) {
  render()
  const url = canvas.toDataURL('image/jpeg', 0.96)
  image.src = url
  save.href = url
  save.download = filename
}
