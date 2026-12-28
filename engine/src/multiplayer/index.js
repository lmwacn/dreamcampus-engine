import { createUI } from './ui.js'
import { createClient, getSession } from './client.js'
import { createTrack, distance, makeRoom, movement, poseOf } from './motion.js'
import { arrangeLabels, createActor } from './actor.js'
import { createFollowCamera } from './camera.js'

// 只有联机站点的学校入口建立会话。独立 HTML、对照页和原有开发服务器不请求网络。
export function createMultiplayer(T, options) {
  const { school, scene, getRoom, getPlayer, getPose, getSeat, restore, clearPath, isActive,
    invalidate, visible, interrupt, notify } = options
  const online = window.origin !== 'null' && /^https?:$/.test(location.protocol) && location.pathname === '/' + school + '/'
  const peers = new Map(), follow = createFollowCamera(T,clearPath)
  const listener = new AbortController()
  let self, identity, saved, me, previous, last, client, sceneID, arrival
  let animated = false, third = false, sitting = false, waveUntil = 0, disposed = false
  let resetFrame = false, actorsChanged = false, closePeer = false
  let action = 'idle', sessionRequest = 0
  const ui = createUI(options, online, {
    load, enter, leave, getPoseSnapshot:currentPose,
    send: (text,scope) => client.send(text,scope),
    clearSpeech() {
      self?.clearSpeech()
      for (const {actor} of peers.values()) actor.clearSpeech()
    },
    view() {
      third = !third
      follow.reset()
      ui.view(third)
      invalidate()
    },
    wave() {
      if (getPlayer().flying || getPlayer().velocity) return notify('落地后可以挥手')
      if (options.controls.moving) return notify('停下后可以挥手')
      if (waveUntil > performance.now()) return
      interrupt?.()
      sitting = false
      waveUntil = performance.now()+2200
      invalidate()
    },
    sit() {
      if (getPlayer().flying || getPlayer().velocity) return notify('落地后可以坐下')
      if (options.controls.moving) return notify('停下后可以坐下')
      const up = sitting || getPose?.() === 'sit'
      interrupt?.()
      sitting = !up
      waveUntil = 0
      invalidate()
    },
  })

  function loadSelf(player) {
    self?.dispose()
    identity = player
    self = undefined
    invalidate()
  }
  function clearPeers() {
    if (peers.size) actorsChanged = true
    for (const peer of peers.values()) peer.actor.dispose()
    peers.clear()
    invalidate()
  }
  function leave() {
    sessionRequest++
    client?.dispose()
    arrival = null
    clearPeers()
    loadSelf(null)
    ui.resetChat()
  }
  async function load() {
    const request = ++sessionRequest
    ui.loading()
    try {
      const profile = await getSession(school)
      if (request !== sessionRequest) return
      saved = profile.saved
      ui.ready(profile,!!(saved && restore))
    } catch (err) {
      if (request === sessionRequest) ui.failed('读取访客资料失败，' + err.message,true)
    }
  }
  function travel({spread = false} = {}) {
    // 地图机位可多人同时到达。普通行走过门、上下楼和坐到指定课桌时不改位置。
    if (spread && identity) arrival = currentPose()
    previous = null
    me = null
    sitting = false
    waveUntil = 0
    follow.reset()
    client?.travel()
    invalidate()
  }
  function currentPose() {
    const player = getPlayer()
    if (!player) return null
    return poseOf(player,getRoom(),getPose?.() || action,getSeat?.())
  }
  async function enter(name,resume) {
    if (identity) {
      if (!client.rename(name)) ui.failed('连接恢复后才能更新昵称',false)
      return
    }
    try {
      if (resume && !await restore(saved)) {
        ui.failed('上次的位置已无法到达，请取消勾选后从当前地点进入',false)
        return
      }
      if (disposed) return
      // 首次联机从看向校名的仰拍机位放平视线，让同学的全身入镜。
      const player = getPlayer()
      if (!resume && restore && !saved && !player.flying) player.pitch = Math.min(0,player.pitch)
      // 加载场景、恢复坐姿后重读玩家，不能沿用登录前一帧的出生点。
      sceneID = getRoom()
      client.connect(name)
    } catch (err) {
      ui.failed('恢复位置失败，' + err.message,false)
    }
  }
  function welcome(message,reconnecting) {
    clearPeers()
    loadSelf(message)
    arrival = message.occupied && !reconnecting ? currentPose() : null
    ui.welcome(message,reconnecting)
    if (reconnecting) notify('已重新连接校园')
  }
  function state(message) {
    ui.count(message.online)
    const player = getPlayer()
    if (!player || message.scene !== getRoom()) return
    actorsChanged = true
    const others = message.players.filter(p => p.id !== identity.id)
    if (arrival) {
      const confirmed = message.players.find(p => p.id === identity.id)
      // 等服务器确认这次跳转，不能在旧场景快照或玩家已经走开后强行调位。
      if (arrival.scene !== message.scene || distance(currentPose(),arrival) > .04 || getSeat?.()) arrival = null
      else if (confirmed && distance(confirmed,arrival) < .04) {
        arrival = null
        if (makeRoom(player,others,clearPath,identity.id)) travel()
      }
    }
    const removed = new Set(peers.keys())
    const now = performance.now()
    for (const p of others) {
      removed.delete(p.id)
      const peer = peers.get(p.id)
      if (peer) {
        peer.actor.rename(p.name)
        peer.track.push(p,now)
      }
      else peers.set(p.id,{
        actor:createActor(T,scene,ui.labels,p,invalidate),
        track:createTrack(p,now),
      })
    }
    for (const id of removed) {
      peers.get(id).actor.dispose()
      peers.delete(id)
    }
    invalidate()
  }
  if (online) {
    client = createClient({
      school, pose:currentPose, welcome, state,
      renamed(player) {
        identity = player
        self?.rename(player.name)
        ui.renamed(player)
      },
      error(message,code) {
        if (code === 'name') ui.failed(message,false)
        else if (code === 'chat') ui.chatFailed(message)
        else ui.issue(message)
      },
      chat(message) {
        if (!getPlayer() || (message.scope === 'nearby' && message.scene !== getRoom())) return
        const mine = message.id === identity.id
        if (!ui.receive(message,mine)) return
        // 全校广播只在界面标明范围，不伪装成站在身边说话。
        if (message.scope !== 'nearby') return
        const actor = mine ? self : peers.get(message.id)?.actor
        actor?.say(message.text)
        invalidate()
      },
      offline(message,reconnecting) {
        clearPeers()
        ui.offline(message,reconnecting)
      },
    })
    window.addEventListener('pagehide', () => client.suspend(), {signal:listener.signal})
    window.addEventListener('pageshow', e => { if (e.persisted) client.resume() }, {signal:listener.signal})
    window.addEventListener('online', () => client.resume(), {signal:listener.signal})
    ui.openLogin()
  }

  function tick(now) {
    ui.show(visible())
    const player = getPlayer()
    if (!player || !isActive()) return
    const dt = Math.min(.16,Math.max(0,(now-(last ?? now))/1000))
    last = now
    const room = getRoom()
    if (room !== sceneID) {
      if (sceneID != null) {
        clearPeers()
        ui.resetChat()
        travel()
      }
      sceneID = room
    }
    const moving = movement(player,previous,dt)
    previous = {x:player.x,z:player.z}
    if (moving !== 'idle' || getPose?.()) {
      sitting = false
      waveUntil = 0
    }
    const next = getPose?.() || (sitting ? 'sit' : now < waveUntil ? 'wave' : moving)
    if (action !== next) {
      action = next
      if (action === 'wave' && !third) notify('你挥了挥手')
      ui.action(action)
      invalidate()
    }
    me = poseOf(player,room,action,getSeat?.())
    client?.update(now)
    // 插值和动作在本帧结束时仍需绘制最后一个位置。静帧模式没有环境动画代为刷新。
    const wasAnimating = animated
    animated = false
    if (third) {
      self ??= createActor(T,scene,ui.labels,identity || {id:'local',name:'',color:'#168997'},invalidate)
      self.update(me,dt)
      animated = self.animating || follow.moving
    } else self?.hide()
    closePeer = false
    for (const {track,actor} of peers.values()) {
      const pose = track.sample(now), metres = distance(pose,me)
      animated ||= track.moving
      if (metres > 100 || (!third && metres < .42)) {
        actor.hide()
        continue
      }
      if (metres < 15) closePeer = true
      actor.update(pose,dt)
      animated ||= actor.animating
    }
    // 人物进出、瞬移或刚停下时，要让有静态累积的校园丢弃旧的背景帧。
    resetFrame = actorsChanged || wasAnimating
    actorsChanged = false
    if (animated || resetFrame) invalidate()
  }
  function applyCamera(camera) {
    if (!me || !getPlayer()) return
    const seated = sitting && !getSeat?.()
    if (seated) camera.position.y = me.y + .82
    if (third && self && !follow.apply(camera,me,last)) self.hide()
    if (!peers.size && !third) return
    camera.updateMatrixWorld()
    const show = visible(), items = []
    self?.project(camera,show,items)
    for (const {actor} of peers.values()) actor.project(camera,show,items,clearPath)
    if (items.length) arrangeLabels(items,window.innerWidth,window.innerHeight)
  }
  return {
    tick, travel, applyCamera,
    get closeActor() { return third || closePeer },
    get busy() { return ui.busy },
    get animated() { return animated || resetFrame },
    dispose() {
      disposed = true
      listener.abort()
      leave()
      ui.dispose()
    },
  }
}
