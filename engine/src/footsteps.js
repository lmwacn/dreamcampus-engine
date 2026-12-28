// 鞋底中心的世界坐标与朝向。以移动距离累计步幅，和摇头、帧率及相机起伏无关。
export function createFootsteps(contact) {
  let phase = 0,
    side = -1,
    lastX,
    lastZ,
    inAir = false
  function reset() {
    phase = 0
    side = -1
    inAir = false
    lastX = undefined
  }
  function stamp(x, z, yaw, foot) {
    contact(
      x + 0.094 * side * Math.cos(yaw),
      z + 0.094 * side * Math.sin(yaw),
      yaw + side * 0.107,
      side,
      foot,
    )
    side = -side
  }
  function update(player, dt) {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('步态需要有限非负秒数')
    if (!player || player.flying) {
      reset()
      return
    }
    const { x, z, yaw, foot, eye, y, velocity } = player
    const air = y > foot + eye + 0.015 || velocity > 0
    if (lastX !== undefined) {
      const dx = x - lastX,
        dz = z - lastZ,
        distance = Math.hypot(dx, dz)
      if (distance > 1.55) {
        reset()
      } else if (!air && inAir) {
        stamp(x, z, yaw, foot)
        stamp(x, z, yaw, foot)
        phase = 0
      } else if (!air && distance > 0) {
        const speed = dt > 0 ? distance / dt : 3
        const stride = 0.56 + Math.min(0.46, speed * 0.047)
        let step = (1 - phase) * stride
        while (step <= distance) {
          const t = step / distance
          stamp(lastX + t * dx, lastZ + t * dz, yaw, foot)
          step += stride
        }
        phase = Math.min(1, Math.max(0, 1 - (step - distance) / stride))
      }
    }
    lastX = x
    lastZ = z
    inAir = air
  }
  return { update, reset }
}
