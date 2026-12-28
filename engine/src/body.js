// 世界坐标以米为单位。存档按毫米取整，贴住楼板时给舍入误差留出余量。
const epsilon = 0.001
const stepUp = 0.24
const stepDown = 0.35

// 在同一根竖线上找脚下最近的支撑和头顶最近的实体，不要求按高度排序。
// 学校提供水平相交的构件，斜坡、旋转门等可在查询时精确计算。
export function spaceAt(player, x, z, foot) {
  let floor = -Infinity, ceiling = Infinity, blocked = false, landable = false
  const head = foot + player.bodyHeight
  player.terrain.volumes(x, z, (bottom, top, land = true) => {
    if (top <= foot + epsilon) {
      if (top > floor) {
        floor = top
        landable = land
      } else if (top === floor && land) landable = true
    } else {
      if (bottom < head - epsilon) blocked = true
      ceiling = Math.min(ceiling, bottom)
    }
  }, foot)
  return { floor, ceiling, blocked, landable }
}

export function stepBody(player, x, z) {
  const grounded = player.grounded
  const feet = player.y - player.eye
  // 只有已站稳的脚能迈台阶。楼层查询失去连续地面时，仍可越过边缘下落。
  let next = feet
  if (grounded) {
    const level = player.terrain.level(x, z, player.foot)
    if (level > feet && level - feet <= stepUp + epsilon) next = level
  }
  const { floor, blocked } = player.spaceAt(x, z, next)
  if (blocked || !Number.isFinite(floor)) return false
  player.foot = floor
  if (grounded && feet - floor <= stepDown + epsilon) player.y = floor + player.eye
  return true
}

// 竖直运动直接截在最先接触的表面。即使本帧能掉过整层也不会漏掉薄板。
function fall(player, dt) {
  const feet = player.y - player.eye
  const { floor, ceiling } = player.spaceAt(player.x, player.z, feet)
  const v = player.velocity
  // 沿用漫游的末速度，长距离坠落也在多人同步的竖向速率上限内。
  player.velocity = Math.max(-22, v - player.gravity * dt)
  const target = feet + (v + player.velocity) * dt / 2
  player.foot = floor
  if (target <= floor) {
    player.y = floor + player.eye
    player.velocity = 0
  } else if (v > 0 && target + player.bodyHeight >= ceiling) {
    player.y = ceiling - player.bodyHeight + player.eye
    player.velocity = 0
  } else player.y = target + player.eye
}

// 飞行和跳跃都以真实脚底查询当前高度层。升降停止后不保留越过梁底的目标。
export function flyBody(player, dt, vertical, run) {
  const { floor, ceiling, landable } = player.spaceAt(player.x, player.z, player.y - player.eye)
  player.foot = floor
  const low = floor + player.eye
  const high = Math.min(player.maxAltitude, ceiling - player.bodyHeight + player.eye)
  if (player.landing) {
    if (!landable) {
      player.landing = false
      player.lift = player.y
      return
    }
    player.y = Math.max(low, player.y - dt * Math.min(36, 2.2 + (player.y - low) * 2.1))
    if (player.y === low) {
      player.landing = player.flying = false
      player.pitch = Math.max(-0.06, player.pitch)
    }
    return
  }
  if (!vertical || vertical * player.climbTime < 0) player.climbTime = 0
  if (vertical) {
    // 某些外廊只比人物高二十厘米。轻点可微调，持续按住才加速，不吸附楼层。
    const speed = player.speed.climbSpeed
    const held = Math.abs(player.climbTime)
    const ramp = Math.max(0, Math.min(1, (held - .12) / .2))
    const rate = run ? player.speed.fastClimbSpeed :
      Math.min(speed, Math.max(1, high - low), 1.6 + (speed - 1.6) * ramp)
    player.climbTime += vertical * dt
    player.lift = player.y + vertical * rate * dt
  }
  player.lift = Math.max(low, Math.min(player.lift, high))
  if (vertical || Math.abs(player.lift - player.y) < 0.002) player.y = player.lift
  else player.y += (player.lift - player.y) * (1 - Math.exp(-dt * 4.8))
}

// 空中沿离地瞬间的世界方向继续运动。碰壁去掉法向速度，保留沿墙的分量。
export function tickBody(player, dt, forward, right, vertical, run) {
  const { speed, yaw } = player
  const pace = player.flying ? (run ? speed.fastFlySpeed : speed.flySpeed) : (run ? speed.runSpeed : speed.walkSpeed)
  const stride = pace / Math.max(1, Math.hypot(forward, right))
  const vx = (Math.cos(yaw) * right + Math.sin(yaw) * forward) * stride
  const vz = (Math.sin(yaw) * right - Math.cos(yaw) * forward) * stride
  const steps = Math.max(1, Math.ceil(dt * 60))
  const h = dt / steps
  for (let i = 0; i < steps; i++) {
    if (player.landing) {
      player.fly(h, 0, false)
      if (!player.landing) break
      continue
    }
    const walking = player.grounded
    if (walking || player.flying || (player.takingOff && (forward || right))) {
      player.vx = vx
      player.vz = vz
    }
    player.takingOff = false
    if (player.flying) player.fly(h, vertical, run)
    else if (!player.grounded) fall(player, h)
    const x = player.x, z = player.z
    const dx = player.vx * h, dz = player.vz * h
    if (player.translate(dx, dz, walking)) break
    if (Math.abs(player.x - x - dx) > epsilon) player.vx = 0
    if (Math.abs(player.z - z - dz) > epsilon) player.vz = 0
  }
}
