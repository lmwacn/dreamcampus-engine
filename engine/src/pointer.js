// 只有浏览器的原生锁定才能留住鼠标。点击意图、请求中和已锁定是三个不同状态。
export function createMouseLook({ canvas, canLook, rotate, clear, onChange, onError }) {
  const doc = canvas.ownerDocument
  const win = doc.defaultView
  const listeners = new AbortController()
  const events = { signal: listeners.signal }
  let wanted = false
  let alt = false
  let pending = null
  let releasing = false
  let disposed = false
  const locked = () => doc.pointerLockElement === canvas
  const ready = () => wanted && !alt && !disposed && !doc.hidden && canLook()
  const active = () => ready() && locked() && !releasing

  function report() {
    if (disposed) return
    onChange(!wanted ? 'free' : alt ? 'alt' : !ready() ? 'paused' : active() ? 'locked' : 'waiting')
  }

  function failed(request, error) {
    // 同一次拒绝可能同时收到 Promise 拒绝和 pointerlockerror。
    if (!request || pending !== request) return
    pending = null
    if (disposed) return listeners.abort()
    if (!wanted) return
    release()
    onError(error)
  }

  async function acquire() {
    const request = {}
    pending = request
    try {
      if (!canvas.requestPointerLock) throw new Error('当前浏览器不支持鼠标锁定')
      await canvas.requestPointerLock()
      // 旧浏览器返回 void。是否成功始终以 pointerlockchange 为准。
    } catch (error) {
      failed(request, error)
    }
  }

  function sync() {
    report()
    // 等待上一条通知，避免把菜单和 Alt 主动解锁误判为用户按下 Esc。
    if (pending || releasing) return
    if (ready()) {
      if (!locked()) acquire()
    } else if (locked()) {
      releasing = true
      doc.exitPointerLock()
    }
  }

  function request() {
    if (disposed || alt || doc.hidden || !canLook()) return
    wanted = true
    sync()
  }

  function release() {
    wanted = false
    alt = false
    clear()
    sync()
  }

  doc.addEventListener('pointerlockchange', () => {
    if (!locked() && !releasing && !pending && !wanted) return
    pending = null
    const escaped = !locked() && !releasing
    releasing = false
    if (escaped) release()
    else sync()
    if (disposed) listeners.abort()
  }, events)
  doc.addEventListener('pointerlockerror', () => {
    failed(pending, new Error('浏览器拒绝了鼠标锁定'))
  }, events)
  doc.addEventListener('mousemove', (event) => {
    if (active() && (event.movementX || event.movementY)) rotate(event.movementX, event.movementY)
  }, events)
  for (const type of ['keydown', 'keyup']) {
    win.addEventListener(type, (event) => {
      if (!wanted || (event.key !== 'Alt' && event.code !== 'AltLeft' && event.code !== 'AltRight')) return
      event.preventDefault()
      alt = type === 'keydown' || event.altKey
      sync()
    }, events)
  }
  win.addEventListener('blur', release, events)
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) release()
  }, events)
  report()
  return {
    active, request, release, sync,
    get engaged() { return wanted },
    get altHeld() { return alt },
    dispose() {
      if (disposed) return
      release()
      disposed = true
      // 发出请求后销毁时，仍需接住迟到的原生锁定并立即交还光标。
      if (!pending) listeners.abort()
    },
  }
}
