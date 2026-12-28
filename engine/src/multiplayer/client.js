import { samePose } from './motion.js'

export async function getSession(school) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 9000)
  try {
    const response = await fetch('/api/session?school=' + encodeURIComponent(school), {
      signal: controller.signal, cache: 'no-store',
    })
    if (!response.ok) throw new Error((await response.text()).trim() || '无法读取访客资料')
    const session = await response.json()
    if (!Number.isSafeInteger(session.serverTime)) throw new Error('未收到有效的校园时间')
    window.dispatchEvent(new CustomEvent('campus:time', { detail:session.serverTime }))
    return session
  } finally {
    clearTimeout(timer)
  }
}

// 服务端负责 WebSocket 心跳。首次连接失败时保留输入，已进入校园则在当前位置重连。
export function createClient({ school, pose, welcome, renamed, state, chat, offline, error }) {
  const url = new URL('/api/ws', location.href)
  url.searchParams.set('school', school)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  let socket, name, retry, timeout, last, sentAt, active = false, attempts = 0
  let generation = 0, connected = false, travel = false, pending = false

  function disconnect() {
    generation++
    clearTimeout(timeout)
    clearTimeout(retry)
    connected = false
    socket?.close()
    socket = null
  }
  function lost(message) {
    disconnect()
    offline(message, active)
    if (!active) return
    const delay = Math.min(15000, 700 * 2 ** attempts++) + Math.random() * 300
    retry = setTimeout(() => connect(name), delay)
  }
  function transmit(message) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 32768) return false
    socket.send(JSON.stringify(message))
    return true
  }
  async function connect(nickname) {
    disconnect()
    name = nickname
    const ticket = generation
    if (active) {
      try {
        // 服务器重启或长时间离线后，重新核实原访客凭证，重连不覆盖本地行走位置。
        await getSession(school)
      } catch (err) {
        if (ticket === generation) lost(err.message)
        return
      }
      if (ticket !== generation) return
    }
    timeout = setTimeout(() => lost('连接超时，请重试'), 10000)
    try {
      socket = new WebSocket(url)
    } catch (err) {
      lost(err.message)
      return
    }
    socket.onopen = () => {
      if (ticket !== generation) return
      last = pose()
      if (!last) return lost('校园场景尚未就绪')
      sentAt = performance.now()
      travel = pending = false
      transmit({ type: 'join', name, ...last })
    }
    socket.onmessage = ({ data }) => {
      if (ticket !== generation) return
      let message
      try {
        message = JSON.parse(data)
      } catch {
        return lost('联机服务返回了无效消息')
      }
      switch (message.type) {
        case 'welcome':
          clearTimeout(timeout)
          name = message.name
          connected = true
          attempts = 0
          welcome(message, active)
          active = true
          break
        case 'renamed':
          clearTimeout(timeout)
          name = message.name
          renamed(message)
          break
        case 'state':
          if (message.scene === last.scene) state(message)
          break
        case 'chat':
          if (message.scope === 'school' || (message.scope === 'nearby' && message.scene === last.scene)) chat(message)
          break
        case 'error':
          if (!connected) return lost(message.message)
          if (message.code === 'name') clearTimeout(timeout)
          if (message.code === 'position') {
            travel = true
            sentAt = performance.now() + 550
          }
          error(message.message,message.code)
          break
        default:
          error('联机协议不匹配，请刷新页面')
      }
    }
    socket.onclose = () => {
      if (ticket === generation) lost('未能连接校园，请检查网络和浏览器 Cookie 设置')
    }
  }
  function update(now, force = false) {
    if (!connected || (!force && !pending && now - sentAt < 100)) return
    const current = pose()
    if (!current) return
    travel ||= current.scene !== last.scene
    if (!travel && samePose(current, last)) return
    if (!transmit({ type: travel ? 'travel' : 'move', ...current })) return
    last = current
    sentAt = now
    travel = pending = false
  }
  return {
    connect, update,
    rename(next) {
      if (!connected || !transmit({type:'rename',name:next})) return false
      timeout = setTimeout(() => lost('更新昵称超时，请重新连接'), 10000)
      return true
    },
    travel() { travel = pending = true },
    send(text, scope) {
      if (!connected || (scope !== 'nearby' && scope !== 'school')) return false
      update(performance.now(), true)
      const current = pose()
      if (!current || current.scene !== last.scene || travel) return false
      return transmit({ type:'chat', text, scope, scene:current.scene })
    },
    suspend() {
      update(performance.now(), true)
      if (socket) offline('入场已中断，请重新进入校园',active)
      disconnect()
    },
    resume() { if (active && !connected) connect(name) },
    dispose() { active = false; disconnect() },
  }
}
