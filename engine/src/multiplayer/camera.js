const clamp = (n, min, max) => Math.max(min, Math.min(max,n))

// 始终在学校刚算好的第一人称相机基础上取景。碰撞、门槛、脚步声都仍由 Walker 驱动。
export function createFollowCamera(T, clearPath) {
  const origin = new T.Vector3(), offset = new T.Vector3(), end = new T.Vector3()
  let length, last, moving = false
  function reset() { length = last = undefined; moving = false }
  function apply(camera, pose, now) {
    const { yaw, pitch, x, y, z } = pose
    const low = pose.action === 'sit' || pose.action === 'crouch'
    origin.set(x, y + (low ? .85 : 1.4), z)
    const down = clamp(.29 - pitch * .88, low ? -.09 : -.17, 1.33)
    const horizontal = Math.cos(down)
    offset.set(-Math.sin(yaw) * horizontal, Math.sin(down), Math.cos(yaw) * horizontal)
    const fov = camera.getEffectiveFOV() * Math.PI / 180
    const ideal = clamp(2.55 / Math.tan(fov * .5), 3.1, 7)
    const fits = n => clearPath(origin, end.copy(origin).addScaledVector(offset,n))
    let safe = ideal
    if (!fits(ideal)) {
      let near = 0, far = ideal
      for (let i=0; i<6; i++) {
        const mid = (near + far) * .5
        if (fits(mid)) near = mid
        else far = mid
      }
      safe = Math.max(0,near - .17)
    }
    // 退到墙前要即时，离开遮挡后缓慢拉远，避免在门框边抖动。
    const dt = last == null ? 0 : Math.max(0, (now-last)/1000)
    length = length == null || length >= safe ? safe : safe + (length-safe)*Math.exp(-10*dt)
    moving = safe - length > .006
    if (!moving) length = safe
    last = now
    if (length < .73) return false
    camera.position.copy(origin).addScaledVector(offset,length)
    camera.rotation.set(-down + Math.min(.09,fov*.085), -yaw, 0, 'YXZ')
    return true
  }
  return { apply, reset, get moving() { return moving } }
}
