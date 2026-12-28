// 网络位置以脚底为基准，不包含第一人称的晃动、机位抬升或镜头后移。
const mm = n => Math.round(n * 1000) / 1000
export function poseOf(p, scene, action, seat) {
  return {
    scene,
    x: mm(seat?.x ?? p.x), y: mm(seat?.y ?? p.y - p.eye), z: mm(seat?.z ?? p.z),
    yaw: mm(Math.atan2(Math.sin(p.yaw), Math.cos(p.yaw))),
    pitch: mm(p.pitch), flying: p.flying, action,
  }
}

export function samePose(a, b) {
  return a && b && a.x === b.x && a.y === b.y && a.z === b.z && a.yaw === b.yaw &&
    a.pitch === b.pitch && a.flying === b.flying && a.action === b.action && a.scene === b.scene
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

// 行走与跑步取真实位移，触屏摇杆、键盘和自动导览无需维护三份动作状态。
export function movement(player, previous, dt) {
  if (player.flying) return 'fly'
  if (player.velocity || Math.abs(player.y - player.eye - player.foot) > .016) return 'jump'
  if (!previous || dt <= 0) return 'idle'
  const metres = Math.hypot(player.x - previous.x, player.z - previous.z)
  if (metres < .0001 || metres > 3) return 'idle'
  return metres > dt * (player.speed.walkSpeed + .35) ? 'run' : 'walk'
}

// 对同一房间的增量快照延后 110 毫秒播放。停步后不外推，跨地点直接落到目标。
export function createTrack(initial, now) {
  const samples = [{ pose: initial, at: now }]
  const shown = { ...initial }
  return {
    push(pose, at) {
      const last = samples.at(-1)
      if (samePose(last.pose, pose)) return
      if (distance(pose, last.pose) > 3) samples.length = 0
      else if (at - last.at > 220) last.at = at - 100
      samples.push({ pose, at })
      if (samples.length > 6) samples.shift()
    },
    sample(now) {
      const at = now - 110
      while (samples.length > 1 && samples[1].at <= at) samples.shift()
      const [a, b] = samples
      // 远端在行走中打开地图或挂起标签页时，不让没有新位移的角色在原地跑步。
      if (!b && now - a.at > 850 && (a.pose.action === 'walk' || a.pose.action === 'run')) {
        return Object.assign(shown, a.pose, {action:'idle'})
      }
      if (!b || at <= a.at) return a.pose
      const t = (at - a.at) / (b.at - a.at)
      const from = a.pose, to = b.pose
      Object.assign(shown, from)
      for (const key of ['x','y','z','pitch']) shown[key] += (to[key]-from[key])*t
      const angle = to.yaw-from.yaw
      shown.yaw += Math.atan2(Math.sin(angle), Math.cos(angle))*t
      return shown
    },
    get moving() { return samples.length > 1 },
  }
}

// 第一次在相同出生点相遇时，只有后到者找空地。用独立的 Walker 探路，
// 不触发过门、自动导航或脚步效果，也不把新玩家放进墙里。
export function makeRoom(player, neighbours, clearPath, id) {
  if (player.flying || player.velocity) return false
  const start = { x: player.x, z: player.z, y: player.foot }
  const crowd = neighbours.filter(p => distance(start,p) < .85)
  if (!crowd.length) return false
  // 同一个快照中可能有多位刚到的玩家，按公开连接 ID 依次留出不同位置。
  let skip = crowd.filter(p => p.id < id).length
  const taken = [...neighbours]
  for (const metres of [3.65, 4.8, 2.45, 1.25, 6.2]) {
    const countAround = Math.floor(Math.PI * 2 * metres)
    const angles = [.32,-.32,0]
    for (let i=1;i<=countAround;i++) angles.push(Math.PI*2*i/countAround)
    for (const delta of angles) {
      const yaw = player.yaw + delta
      const probe = Object.create(player)
      const count = Math.ceil(metres / player.strideLimit)
      let free = true
      for (let i = 1; i <= count; i++) {
        const x = player.x + Math.sin(yaw)*metres*i/count
        const z = player.z - Math.cos(yaw)*metres*i/count
        if (!probe.tryStep(x,z) || Math.abs(probe.foot - player.foot) > .28) {
          free = false
          break
        }
        probe.x = x
        probe.z = z
      }
      const spot = {x:probe.x,y:probe.foot,z:probe.z}
      if (!free || taken.some(p => distance(p,spot) < .85) || !clearPath(player,probe)) continue
      if (skip-- > 0) {
        taken.push(spot)
        continue
      }
      // 让对方位于画面靠右处，切换至跟随视角后也不会被自己的后脑挡住。
      player.go({ x: probe.x, z: probe.z, foot: probe.foot, yaw: yaw + Math.PI - .26, pitch: -.09 })
      return true
    }
  }
  return false
}
