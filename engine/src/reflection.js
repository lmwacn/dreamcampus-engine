// 用旧镜像的投影检查新视锥。近处的取样点在玻璃或水面上，最远的取样点
// 沿反射方向趋向无穷远。两端都在安全范围内，才能复用中间任意深度的颜色。
export function createReflectionCoverage(T) {
  const projection = new T.Matrix4()
  const ray = new T.Vector3(), eye = new T.Vector3()
  const start = new T.Vector4(), end = new T.Vector4()
  function inside(v, limit) {
    return v.w > 0 && Math.max(Math.abs(v.x), Math.abs(v.y)) <= v.w * limit
  }
  return (source, mirror, normal, anchor, reserve = .028) => {
    source.updateWorldMatrix(true, false)
    const basis = source.matrixWorld.elements, m = source.projectionMatrix.elements
    eye.setFromMatrixPosition(source.matrixWorld)
    const distance = normal.dot(eye) - normal.dot(anchor)
    if (Math.abs(distance) <= 1e-6) return false
    const limit = 1 - reserve
    eye.addScaledVector(normal, -2 * distance)
    projection.multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse)
    start.set(eye.x, eye.y, eye.z, 1).applyMatrix4(projection)
    for (let x = -1; x <= 1; x += 2) for (let y = -1; y <= 1; y += 2) {
      const u = (x + m[8]) / m[0], v = (y + m[9]) / m[5]
      ray.set(basis[0]*u + basis[4]*v - basis[8],
              basis[1]*u + basis[5]*v - basis[9],
              basis[2]*u + basis[6]*v - basis[10]).reflect(normal)
      end.set(ray.x, ray.y, ray.z, 0).applyMatrix4(projection)
      if (!inside(end, limit)) return false
      // 按交点的逆深度计算齐次坐标。平行或背离平面的角点只需检查方向，
      // 避免在地平线附近除以近零的入射角。
      const inverse = normal.dot(ray) / distance
      if (inverse > 0 && !inside(end.addScaledVector(start, inverse), limit)) return false
    }
    return true
  }
}

// 一份预算只服务一个主画面。失效的镜面必须立即更新。仍有效时最多主动补拍一张，
// 用于把即将同时越界的取景拆到相邻两帧，不在停步时额外刷新。
export function createReflectionBudget() {
  let used = false, approaching = false, x, y, z, dx, dy, dz
  return {
    begin(camera) {
      used = approaching = false
      camera?.updateWorldMatrix(true, false)
      const m = camera?.matrixWorld.elements
      dx = m && x !== undefined ? m[12] - x : 0
      dy = m && y !== undefined ? m[13] - y : 0
      dz = m && z !== undefined ? m[14] - z : 0
      x = m?.[12]
      y = m?.[13]
      z = m?.[14]
    },
    // 只预测连续运动的下一步。急转、传送或跨度大于可复用距离时照常检查真实投影。
    motion(eye, reach) {
      if (used || x === undefined) return false
      const step = dx*dx + dy*dy + dz*dz
      const limit = reach * reach
      if (step < 1e-8 || step >= limit) return false
      const a = x - eye.x, b = y - eye.y, c = z - eye.z
      const d = a*a + b*b + c*c
      if (d >= limit || d + step + 2*(a*dx + b*dy + c*dz) < limit) return false
      // 仅在下一步有两面镜子即将同时越界时，提前更新后登记的一面。
      // 低帧率时一步可能跨过大半个复用区间。至少走完四分之三才提前，
      // 避免每两步就重拍一次原本可以用三步的窗面。
      if (approaching) return this.claim(false, d >= .75 * .75 * limit)
      approaching = true
      return false
    },
    claim(required, preferred = false) {
      if (!required && (used || !preferred)) return false
      used = true
      return true
    },
  }
}

// 只有尚在投影范围内的小幅移动、风动更新可以错开。持续繁忙时最多多等一个间隔，
// 站定后补齐最终视差。裁面失败或绘制中断都不会让下一帧读取已被改写的旧图。
export function createReflectionSchedule(invalidated = (frame, last) => frame.light !== last.light) {
  let last
  function claim(frame, changed, moving, interval, idle = Infinity) {
    if (last === frame) return false
    const age = last ? frame.now - last.now : Infinity
    const required = !last || changed || frame.photo || last.photo || invalidated(frame, last) ||
      (moving && (frame.still || age >= 2 * interval)) || age >= idle + interval
    if (!frame.budget.claim(required, (moving && age >= interval) || age >= idle)) return false
    last = undefined
    return true
  }
  // 快门偏移可能让地平线刚好越过画面，只清理更早主帧的记录。
  return { claim, commit(frame) { last = frame }, clear(frame) { if (last !== frame) last = undefined } }
}

// 在普通视锥内再检查实际接收反射的区域。输入为包含全部动画范围的世界包围盒。
// 只裁掉整个盒子都够不到的批次。近处门扇、斜面或不确定的范围仍走完整视锥。
export function createReflectionClip() {
  let x, bottom, z, slope2
  function reachesWater(box) {
    const dx = Math.max(0, box.min.x - x, x - box.max.x)
    const dz = Math.max(0, box.min.z - z, z - box.max.z)
    const top = box.max.y - bottom
    return top >= 0 && top * top >= (dx * dx + dz * dz) * slope2
  }
  let axis, lateral, dir, eyeD, eyeU, y, left, right, low, high
  function reachesPane({ min, max }) {
    const near = Math.max(0, dir > 0 ? min[axis] - eyeD : eyeD - max[axis])
    const far = dir > 0 ? max[axis] - eyeD : eyeD - min[axis]
    return far > 0 && max[lateral] - eyeU >= left * (left > 0 ? near : far) &&
      min[lateral] - eyeU <= right * (right > 0 ? far : near) &&
      max.y - y >= low * (low > 0 ? near : far) &&
      min.y - y <= high * (high > 0 ? far : near)
  }
  return {
    // 眼睛离水面越高，能透过近处水膜看到的最低仰角就越大。radius 为着色器
    // 中反射完全淡出的距离。给水波、滤波、地砖高差和复用时的眼位变化留出余量。
    water(eye, level, radius, padding) {
      if (!(radius > 0 && padding >= 0)) throw new RangeError('需要正确的倒影半径和取样余量')
      x = eye.x
      z = eye.z
      bottom = eye.y - .15
      const slope = (level - eye.y - .1) / radius - padding
      if (slope <= 0) return
      slope2 = slope * slope
      return reachesWater
    },
    // 取共面窗组的完整轮廓，包含当前视口外的开间，保证后续转头仍可复用。
    pane(eye, pane, padding) {
      if (!(padding >= 0)) throw new RangeError('需要正确的窗面余量')
      axis = pane.axis
      lateral = axis === 'x' ? 'z' : 'x'
      eyeD = eye[axis]
      eyeU = eye[lateral]
      y = eye.y
      const d = Math.abs(pane.pos - eyeD)
      if (d < 1) return
      dir = Math.sign(pane.pos - eyeD)
      const { min, max } = pane.box
      const gap = .25 + padding * d
      left = (min[lateral] - eyeU - gap) / d
      right = (max[lateral] - eyeU + gap) / d
      low = (min.y - y - gap) / d
      high = (max.y - y + gap) / d
      return reachesPane
    },
  }
}

// 用镜像每米覆盖的像素数选已有的细节层级。只短暂交换可见性，不能调用
// LOD.update，否则副相机选择的层级会改变主画面下一帧的滞回阈值。
export function createReflectionLevels() {
  const original = [], substitute = []
  return (renderer, scene, mirror, primary, groups) => {
    const height = renderer.getRenderTarget().height
    const scale = height * mirror.projectionMatrix.elements[5] /
      (renderer.domElement.height * primary.projectionMatrix.elements[5])
    // 保留滤波余量。镜像不提高主画面的几何等级，也不缩减到原视距的三分之一以下。
    const density = Math.max(.34, Math.min(1, 1.25 * scale))
    const eye = mirror.matrixWorld.elements
    try {
      for (const group of groups) {
        if (!group.visible) continue
        const levels = group.levels
        const index = group.getCurrentLevel()
        if (index + 1 >= levels.length) continue
        const current = levels[index].object
        if (!current.visible) continue
        const m = group.matrixWorld.elements
        const x = eye[12] - m[12], y = eye[13] - m[13], z = eye[14] - m[14]
        const distance2 = x*x + y*y + z*z
        // 分区树冠的切换距离包含整片半径。只有距其外沿的可视距离随像素数缩短。
        const volume = current.isInstancedMesh ? current : current.geometry
        if (current.isInstancedMesh && !volume.boundingSphere) volume.computeBoundingSphere()
        const radius = volume?.boundingSphere?.radius ?? 0
        let choose = index
        for (let i = index + 1; i < levels.length; i++) {
          const span = levels[i].distance
          const threshold = (span - Math.max(0, span - radius) * (1 - density)) * primary.zoom
          if (distance2 < threshold * threshold) break
          choose = i
        }
        const next = levels[choose].object
        if (next.visible) continue
        original.push(current)
        substitute.push(next)
        current.visible = false
        next.visible = true
      }
      return renderer.render(scene, mirror)
    } finally {
      for (const obj of original) obj.visible = true
      for (const obj of substitute) obj.visible = false
      original.length = substitute.length = 0
    }
  }
}
