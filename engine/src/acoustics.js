import { createSoundField } from './acousticsField.js'

// 用户授权、场景暂停和页面隐藏是三个独立状态。切回前台不覆盖手动关闭或面板暂停。
export function createCampusSound({ onError = (error) => console.error(error) } = {}) {
  const doc = globalThis.document, win = doc?.defaultView
  let enabled = false, paused = false, away = false, disposed = false
  let context, field, pending
  const active = () => enabled && !paused && !doc?.hidden && !away && !disposed

  function detach() {
    field?.disconnect()
    field = undefined
  }

  async function sync() {
    // Chrome 在 resume 后立刻 suspend 时，可能直到下次唤醒才答复旧的 resume。
    // 让旧调用方及时结束等待，但只有最新一次请求能创建声场。
    pending?.()
    const replaced = new Promise((resolve) => { pending = resolve })
    const request = pending
    try {
      if (enabled && !context) {
        const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext
        if (!AudioContext) throw new Error('当前浏览器不支持环境音')
        context = new AudioContext({ latencyHint: 'interactive' })
      }
      if (!active()) {
        // 不依赖浏览器何时完成 suspend，先断开输出并清掉在途的脚步、回声和雨滴。
        detach()
        if (context) await Promise.race([context.suspend(), replaced])
        return
      }
      // 在用户点击的同一调用栈里唤醒。切走后迟到的成功事件不能再次接通扬声器。
      await Promise.race([context.resume(), replaced])
      if (request === pending && active()) field ??= createSoundField(context)
    } catch (error) {
      if (request !== pending) return
      enabled = false
      detach()
      const failed = context
      context = undefined
      if (failed && failed.state !== 'closed') await failed.close()
      throw error
    } finally {
      if (request === pending) pending = undefined
    }
  }
  function visibility() {
    if (enabled) sync().catch(onError)
  }
  function hide() {
    away = true
    visibility()
  }
  function show() {
    away = false
    visibility()
  }
  function pause(value) {
    if (paused === !!value) return
    paused = !!value
    visibility()
  }
  doc?.addEventListener('visibilitychange', visibility)
  win?.addEventListener('pagehide', hide)
  win?.addEventListener('pageshow', show)
  return {
    get enabled() { return enabled },
    async setEnabled(value) {
      if (disposed) throw new Error('环境音已销毁')
      enabled = !!value
      await sync()
    },
    update(player, dt, scene) {
      if (!enabled) return
      if (scene.paused !== undefined) pause(scene.paused)
      if (field && active()) field.update(player, dt, scene)
    },
    reset() { field?.reset() },
    pause,
    async dispose() {
      if (disposed) return
      disposed = true
      enabled = false
      pending?.()
      pending = undefined
      doc?.removeEventListener('visibilitychange', visibility)
      win?.removeEventListener('pagehide', hide)
      win?.removeEventListener('pageshow', show)
      detach()
      if (context && context.state !== 'closed') await context.close()
      context = undefined
    },
  }
}

// 键盘与触屏共用原生复选框。音频上下文只在用户勾选后创建，失败时由原页面提示并同步实际状态。
export function bindCampusSound(input, notify) {
  function onError(error) {
    input.checked = sound.enabled
    console.error(error)
    notify('环境音未能开启，请重试。' + error.message)
  }
  const sound = createCampusSound({ onError })
  input.checked = false
  input.addEventListener('change', async () => {
    try {
      await sound.setEnabled(input.checked)
      input.checked = sound.enabled
    } catch (error) {
      onError(error)
    }
  })
  return sound
}

// 以实际树冠为声源。每走过一米才重选一次，转身时由混音器逐帧更新方向。
export function listenToTrees(crowns) {
  let x = Infinity, z = Infinity, nearest
  return (player) => {
    if ((player.x - x) ** 2 + (player.z - z) ** 2 < 1) return nearest
    x = player.x
    z = player.z
    nearest = undefined
    let best = 9
    for (const [tx, , tz, , width] of crowns) {
      const radius = 5.8 + Math.min(7, width * 1.47)
      const score = ((tx - x) ** 2 + (tz - z) ** 2) / (radius * radius)
      if (score < best) {
        best = score
        nearest = { x: tx, z: tz, radius }
      }
    }
    return nearest
  }
}
