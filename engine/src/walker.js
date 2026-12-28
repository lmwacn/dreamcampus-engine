import { spaceAt, stepBody, flyBody, tickBody } from './body.js'
export { campusBoundary } from './campusBoundary.js'
export { volumeIndex } from './volumeIndex.js'

const clamp = (n, min, max) => Math.max(min, Math.min(max, n))

// 简单地形使用轴对齐碰撞盒。多层场景可直接提供同一组查询函数。
export function boxTerrain({ height, obstacles, contains, radius = 0.255, stepHeight = 0.2 }) {
  const overlaps = (b, x, z) =>
    Math.abs(x - b.x) < b.w * 0.5 + radius && Math.abs(z - b.z) < b.d * 0.5 + radius
  return {
    height, contains,
    level(x, z, from) {
      const next = height(x, z)
      return next - from <= stepHeight ? next : -Infinity
    },
    blocked(x, z, foot, airborne) {
      return obstacles.some((b) => (airborne || !b.overhead) && foot < b.h + 0.01 && overlaps(b, x, z))
    },
    roof(x, z) {
      let top = height(x, z)
      for (const b of obstacles) if (overlaps(b, x, z)) top = Math.max(top, b.h)
      return top
    },
  }
}

const normalGait = { walkRate: 10, runRate: 16, walkBob: 0.022, runBob: 0.022, sway: 0, smoothing: (dt) => Math.min(1, dt * 15) }

// 联机坐标记的是脚底。先用当前位置相同的地形和楼层查询核对存档，失败时不改变玩家。
export function resumeStop(player, saved, getRoom) {
  if (!saved) return null
  const { x, y, z, yaw, pitch, flying, scene } = saved
  if (![x, y, z, yaw, pitch].every(Number.isFinite) || Math.abs(pitch) > Math.PI / 2 ||
      typeof flying !== 'boolean') return null
  const { terrain, eye } = player
  const probe = Object.assign(Object.create(player), { x, y: y + eye, z, yaw, pitch, flying, foot: y })
  if (!terrain.contains(x, z, probe)) return null
  const stop = { x, z, yaw, pitch }
  if (terrain.volumes) {
    const space = player.spaceAt(x, z, y)
    if (space.blocked || !Number.isFinite(space.floor) || probe.y > player.maxAltitude) return null
    probe.foot = space.floor
    if (flying) stop.altitude = probe.y
    // 存档没有速度。跳跃或从楼顶下落时断线，都在最先接触的支撑面恢复。
    else probe.y = probe.foot + eye
  } else if (flying) {
    const ground = terrain.height(x, z)
    if (!Number.isFinite(ground) || y < ground || probe.y > player.maxAltitude ||
        terrain.blocked(x, z, y, true)) return null
    stop.altitude = probe.y
    probe.foot = ground
  } else {
    // 跳跃中断线时仅在本次跳跃能达到的高度内找脚下的楼面，避免掉到楼下。
    const jump = player.speed.jumpSpeed ** 2 / (2 * player.gravity)
    if (!Number.isFinite(jump)) return null
    let floor
    for (let drop = 0; drop <= jump + 0.25; drop += 0.25) {
      const level = terrain.level(x, z, y - drop)
      if (!Number.isFinite(level) || level > y + 0.01) continue
      if (y - level > jump + 0.01 || terrain.blocked(x, z, level, false)) return null
      floor = level
      break
    }
    if (floor === undefined) return null
    probe.foot = floor
    probe.y = floor + eye
  }
  if (getRoom(probe) !== scene) return null
  return { ...stop, foot: probe.foot }
}

// 坐标以米为单位，朝向以弧度表示，yaw 为零时朝向 -Z。
export class Walker {
  constructor({
    terrain, spawn, eye = 1.65, walkSpeed = 2.64, runSpeed = 9.6,
    flySpeed = 8.3, fastFlySpeed = 19.68, maxAltitude = 48,
    strideLimit = 0.13, followFloor = false, gait = normalGait,
    jumpSpeed = 5.4, gravity = 14, clearance = eye + 0.02,
    climbSpeed = 10, fastClimbSpeed = 22, bodyHeight = eye + 0.14,
  }) {
    if (!(strideLimit > 0)) throw new RangeError('分步距离必须为正')
    this.terrain = terrain
    this.eye = eye
    this.bodyHeight = bodyHeight
    this.speed = { walkSpeed, runSpeed, flySpeed, fastFlySpeed, jumpSpeed, climbSpeed, fastClimbSpeed }
    this.gravity = gravity
    this.clearance = clearance
    this.walkDistance = 0
    this.maxAltitude = maxAltitude
    this.strideLimit = strideLimit
    this.followFloor = followFloor
    this.gait = { ...normalGait, ...gait }
    this.go(spawn)
  }

  floorAt(x, z) {
    return this.terrain.level(x, z, this.terrain.height(x, z))
  }

  go({ x, z, yaw = 0, pitch = 0, altitude, foot }) {
    if (altitude != null && this.terrain.volumes) foot = this.spaceAt(x, z, altitude - this.eye).floor
    else foot ??= this.floorAt(x, z)
    if (!Number.isFinite(foot)) throw new RangeError('落点没有可行走的地面')
    Object.assign(this, {
      x, z, yaw, pitch, foot, y: altitude ?? foot + this.eye,
      flying: altitude != null, landing: false, lift: altitude ?? 0,
      vx: 0, vz: 0, velocity: 0, takingOff: false, climbTime: 0, bob: 0, sway: 0, step: 0,
    })
  }

  blocked(x, z, foot, airborne = this.flying) {
    if (this.terrain.volumes && (airborne || !this.terrain.blocked)) return this.spaceAt(x, z, foot).blocked
    return this.terrain.blocked(x, z, foot, airborne)
  }

  spaceAt(x, z, foot) { return spaceAt(this, x, z, foot) }
  get grounded() {
    return !this.flying && !this.velocity && Math.abs(this.y - this.foot - this.eye) < 0.001
  }

  get height() { return this.y - this.terrain.height(this.x, this.z) }

  // 分层场景只检查当前的净空和脚下支撑。平面场景沿用整列起降检查。
  flightBlock() {
    if (this.landing) return null
    if (this.terrain.flightBlock) return this.terrain.flightBlock(this)
    if (this.terrain.volumes) {
      const { floor, ceiling, blocked, landable } = this.spaceAt(this.x, this.z, this.y - this.eye)
      if (this.flying) return blocked || !landable || !Number.isFinite(floor) ? 'landing' : null
      return blocked || ceiling - floor < this.bodyHeight + 0.01 ? 'overhead' : null
    }
    return this.blocked(this.x, this.z, 0, true) ? (this.flying ? 'landing' : 'overhead') : null
  }

  toggle(onBlocked) {
    if (this.landing) {
      this.landing = false
      this.lift = this.y
      return true
    }
    const reason = this.flightBlock()
    if (reason) {
      onBlocked?.(reason)
      return false
    }
    if (this.flying) {
      const foot = this.terrain.volumes
        ? this.spaceAt(this.x, this.z, this.y - this.eye).floor : this.floorAt(this.x, this.z)
      if (!Number.isFinite(foot) || (!this.terrain.volumes && this.blocked(this.x, this.z, foot, false))) {
        onBlocked?.('landing')
        return false
      }
      this.foot = foot
      this.landing = true
    } else {
      const headroom = this.terrain.volumes
        ? this.spaceAt(this.x, this.z, this.y - this.eye).ceiling - (this.y - this.eye + this.bodyHeight)
        : Infinity
      if (this.terrain.volumes && (!this.grounded || headroom < 8.35)) {
        this.lift = this.y + (this.grounded ? Math.min(0.32, headroom * 0.5) : 0)
      } else {
        this.pitch = Math.min(-0.34, this.pitch)
        this.lift = Math.max(this.foot + this.eye + 8.35, this.y)
      }
      this.flying = true
    }
    this.vx = this.vz = this.climbTime = 0
    this.takingOff = false
    this.velocity = 0
    return true
  }

  turn(dx, dy) {
    this.yaw += dx
    this.pitch = clamp(this.pitch + dy, -1.53, 1.48)
  }

  jump() {
    if (!this.grounded) return
    this.velocity = this.speed.jumpSpeed
    this.takingOff = true
  }

  fly(dt, vertical, run) {
    if (this.terrain.volumes) return flyBody(this, dt, vertical, run)
    if (this.landing) {
      const floor = this.foot + this.eye
      this.y = Math.max(floor, this.y - dt * Math.min(36, 2.2 + (this.y - floor) * 2.1))
      if (this.y === floor) {
        this.landing = this.flying = false
        this.pitch = Math.max(-0.06, this.pitch)
      }
      return
    }
    const low = Math.max(2.25, this.terrain.height(this.x, this.z) + this.eye,
      this.terrain.roof(this.x, this.z) + this.clearance)
    const speed = run ? this.speed.fastClimbSpeed : this.speed.climbSpeed
    this.lift = clamp(this.lift + vertical * dt * speed, low, this.maxAltitude)
    this.y += (this.lift - this.y) * (1 - Math.exp(-dt * 4.8))
    if (Math.abs(this.y - this.lift) < 0.002) this.y = this.lift
  }

  // 导览或场景门槛已确认可达时，平移脚面并保留正在进行的跳跃。
  relocate(x, z, foot = this.floorAt(x, z)) {
    if (!Number.isFinite(foot)) throw new RangeError('目标没有可行走的地面')
    this.walkDistance += Math.hypot(x - this.x, z - this.z)
    this.y += foot - this.foot
    this.foot = foot
    this.x = x
    this.z = z
  }

  tryStep(x, z) {
    if (!this.terrain.contains(x, z, this)) return false
    if (this.terrain.volumes) return stepBody(this, x, z)
    if (this.flying) {
      const foot = this.y - this.eye
      return this.terrain.height(x, z) <= foot && !this.blocked(x, z, foot)
    }
    const foot = this.terrain.level(x, z, this.foot)
    if (!Number.isFinite(foot) || this.blocked(x, z, foot)) return false
    this.foot = foot
    return true
  }

  // 分轴滑墙。遇到障碍时二分最后一小步，避免高速时卡在门框或台阶前。
  advance(axis, delta) {
    if (!delta) return
    const test = axis === 'x' ? (v) => this.tryStep(v, this.z) : (v) => this.tryStep(this.x, v)
    let at = this[axis], goal = at + delta
    if (test(goal)) {
      this[axis] = goal
      return
    }
    for (let i = 0; i < 5; i++) {
      const mid = (at + goal) / 2
      if (test(mid)) at = mid
      else goal = mid
    }
    this[axis] = at
  }

  // 键盘、触屏和场景主动引导都走同一套朝向换算与碰撞检查。
  move(forward, right, distance) {
    if ((!forward && !right) || this.landing) return
    const { yaw } = this
    const stride = distance / Math.max(1, Math.hypot(forward, right))
    const dx = (Math.cos(yaw) * right + Math.sin(yaw) * forward) * stride
    const dz = (Math.sin(yaw) * right - Math.cos(yaw) * forward) * stride
    this.translate(dx, dz)
  }

  translate(dx, dz, onFoot = this.grounded) {
    if (!dx && !dz) return
    const { x, z } = this
    if (this.terrain.volumes) {
      const n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / this.strideLimit)
      for (let i = 0; i < n; i++) {
        const result = this.terrain.transition?.(this, this.x + dx / n, this.z + dz / n)
        if (result === 'moved') continue
        if (result) return true
        const a = this.x, b = this.z, walking = onFoot && this.grounded
        this.advance('x', dx / n)
        this.advance('z', dz / n)
        if (walking) this.walkDistance += Math.hypot(this.x - a, this.z - b)
      }
      return
    }
    if (!this.flying && this.terrain.transition?.(this, x + dx, z + dz)) return
    const n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / this.strideLimit)
    for (let i = 0; i < n; i++) {
      this.advance('x', dx / n)
      this.advance('z', dz / n)
    }
    if (!this.flying) this.walkDistance += Math.hypot(this.x - x, this.z - z)
  }

  tick(dt, { forward = 0, right = 0, vertical = 0, run = false }) {
    const { x, y, z, bob, sway, speed, gait } = this
    if (this.terrain.volumes) tickBody(this, dt, forward, right, vertical, run)
    else {
      const pace = this.flying ? (run ? speed.fastFlySpeed : speed.flySpeed) : (run ? speed.runSpeed : speed.walkSpeed)
      const grounded = Math.abs(this.y - this.foot - this.eye) < 0.002 && this.velocity <= 0
      const descending = this.landing
      if (this.flying) this.fly(dt, vertical, run)
      if (!descending) this.move(forward, right, dt * pace)
      const floor = this.foot + this.eye
      if (!this.flying) {
        if (this.followFloor && grounded) this.y = floor
        this.velocity = Math.max(-22, this.velocity - this.gravity * dt)
        this.y = Math.max(floor, this.y + this.velocity * dt)
        if (this.y <= floor) this.velocity = 0
      }
    }
    const walking = this.grounded && (x !== this.x || z !== this.z)
    const weight = walking ? Math.min(1, Math.hypot(forward, right)) : 0
    this.step += dt * (run ? gait.runRate : gait.walkRate) * weight
    const smooth = gait.smoothing(dt)
    this.bob += (Math.sin(this.step) * (run ? gait.runBob : gait.walkBob) * weight - this.bob) * smooth
    this.sway += (Math.sin(this.step * 0.5 - 0.52) * gait.sway * weight - this.sway) * smooth
    if (Math.abs(this.bob) < 0.0001) this.bob = 0
    if (Math.abs(this.sway) < 0.0001) this.sway = 0
    return x !== this.x || y !== this.y || z !== this.z || bob !== this.bob || sway !== this.sway
  }
}
