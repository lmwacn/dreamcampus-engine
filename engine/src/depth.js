// 普通透视的远处深度误差近似与 z² / near 成正比。只在视点有安全净空时前移近裁面，
// 保持门洞斜投影、倒影、雾和远景天际线使用同一套 WebGL 深度约定。
const flightTiers = [4, 2, 1, .5, .25]
const walkTiers = [.5, .25]

// 输入为 1/near、1/far。直接从接近 1 的采样值恢复距离，避免把 far/(far-near)
// 先舍入到单精度后再相减。斜裁剪的镜面和门后画面必须使用各自的逆矩阵。
export const depthDistance = `
  float campusDistance(float d, vec2 inverseClip) {
    return 1./((1.-d)*inverseClip.x+d*inverseClip.y);
  }
`

export function aerialNear(camera, base, ceiling, climate, closeActor = false) {
  return closeActor ? base : clearNear(camera, base, ceiling, climate, true)
}

// 步行也需要分清百米外的窗框和墙面。只在镜头周围有净空时提高精度，
// 收回时立即生效，再次前移时额外留 12 厘米，避免脚步起伏反复切换投影。
export function walkingNear(camera, base, ceiling, climate, closeActor = false, previous = base) {
  return closeActor ? base : clearNear(camera, base, ceiling, climate, false, previous)
}

function clearNear(camera, base, ceiling, climate, flying, previous) {
  if (!camera.isPerspectiveCamera) throw new TypeError('镜头净空需要透视相机')
  let { x, y, z } = camera.position
  const p = camera.projectionMatrix.elements
  let radiusScale
  if (camera.parent || !camera.matrixAutoUpdate || camera.scale.x !== 1 || camera.scale.y !== 1 || camera.scale.z !== 1) {
    // 跟拍支架可能带平移、旋转和非均匀缩放。把四个角的方向向量变到净空图使用的世界坐标。
    camera.updateWorldMatrix(true,false)
    const m = camera.matrixWorld.elements
    x = m[12]
    y = m[13]
    z = m[14]
    radiusScale = 0
    for (let i = -1; i <= 1; i += 2) for (let j = -1; j <= 1; j += 2) {
      const a = (i + p[8]) / p[0], b = (j + p[9]) / p[5]
      const r = Math.hypot(m[0]*a + m[4]*b - m[8], m[1]*a + m[5]*b - m[9], m[2]*a + m[6]*b - m[10])
      radiusScale = Math.max(radiusScale,r)
    }
  } else radiusScale = Math.hypot(1, (1 + Math.abs(p[8])) / p[0], (1 + Math.abs(p[9])) / p[5])
  if (!Number.isFinite(radiusScale)) return base
  // 降水会落到镜头前约 35 厘米。只在没有近处粒子时启用米级档位。
  const limit = climate?.rain > 0 || climate?.flakes > 0 ? .25 : 4
  for (const near of flying ? flightTiers : walkTiers) {
    if (near > limit || near <= base || near >= camera.far) continue
    // 用包住近裁面四角的球查询整个邻域。步行时可忽略下沿高于球顶的悬空物，
    // 飞行仍按最高点判断，不能把树冠当成可自由穿过的空间。
    const margin = flying ? .45 : near > previous ? .30 : .18
    const radius = near * radiusScale + margin
    const top = flying ? ceiling(x, z, radius) : ceiling(x, z, radius, y + radius)
    if (y - top > radius) return near
  }
  return base
}

// 没有飞行高度图的学校，由静态实体建立保守的四米网格。合并网格可能高估屋顶，
// 此时宁可用较近的裁面。场景就绪后构建一次，后续每帧查询附近几个网格。
function roofGrid(T, scene, walking) {
  const cell = n => Math.floor(n / 4)
  const grid = new Map()
  let background = 0
  const box = new T.Box3(), local = new T.Matrix4(), world = new T.Matrix4()
  function include() {
    if (box.isEmpty()) return
    const { min, max } = box
    if (![min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite))
      throw new RangeError('飞行净空依赖有限的几何边界')
    if (max.y <= 0) return
    // 远景地形可能横跨数十公里，直接计入全局上界，避免展开数百万个空网格。
    const x0 = cell(min.x), x1 = cell(max.x), z0 = cell(min.z), z1 = cell(max.z)
    if ((x1-x0+1) * (z1-z0+1) > 65536) {
      background = Math.max(background, max.y)
      return
    }
    // 雨棚与架空线会占满最高点图，却未必挡住步行镜头。只为地面附近有实体的
    // 格子分配 4×4 个一米小格，每个整数的 32 位覆盖 0～8 米，每层 25 厘米。
    const mask = walking && min.y < 8
      ? (-1 << Math.max(0, Math.floor(min.y*4))) & (-1 >>> Math.max(0, 31-Math.floor(max.y*4)))
      : 0
    for (let x = x0; x <= x1; x++) {
      if (!grid.has(x)) grid.set(x, new Map())
      const row = grid.get(x)
      for (let z = z0; z <= z1; z++) {
        let tile = row.get(z)
        if (!tile) row.set(z, tile = { top: 0 })
        tile.top = Math.max(tile.top, max.y)
        if (!mask) continue
        tile.layers ??= new Uint32Array(16)
        const left = Math.max(0, Math.floor(min.x)-4*x), right = Math.min(3, Math.floor(max.x)-4*x)
        const start = Math.max(0, Math.floor(min.z)-4*z), end = Math.min(3, Math.floor(max.z)-4*z)
        for (let i = start; i <= end; i++)
          for (let j = left; j <= right; j++) tile.layers[4*i+j] |= mask
      }
    }
  }
  const point = new T.Vector3()
  scene.updateWorldMatrix(true,true)
  scene.traverse(obj => {
    if (!obj.isMesh || obj.userData.ignoreFlight || obj.material?.depthTest === false) return
    if (obj.userData.flightEnvelope) {
      box.copy(obj.userData.flightEnvelope).applyMatrix4(obj.matrixWorld)
      return include()
    }
    const g = obj.geometry
    if (!g.boundingBox) g.computeBoundingBox()
    if (!obj.isInstancedMesh) {
      box.copy(g.boundingBox).applyMatrix4(obj.matrixWorld)
      // 跨校区合并的屋顶和树带，其大包围盒会误封整片天空。按三角形覆盖的格子细分。
      if (box.max.y <= 0 || (box.max.x - box.min.x < 12 && box.max.z - box.min.z < 12))
        return include()
      const p = g.attributes.position, index = g.index
      const count = index?.count ?? p.count
      for (let i = 0; i + 2 < count; i += 3) {
        box.makeEmpty()
        for (let k = i; k < i + 3; k++) {
          point.fromBufferAttribute(p,index ? index.getX(k) : k).applyMatrix4(obj.matrixWorld)
          box.expandByPoint(point)
        }
        include()
      }
      return
    }
    // 距离分级可能临时把 count 收到 0，仍要包括远处此刻不可见的屋檐。
    for (let i = 0; i < obj.instanceMatrix.count; i++) {
      obj.getMatrixAt(i, local)
      box.copy(g.boundingBox).applyMatrix4(world.multiplyMatrices(obj.matrixWorld, local))
      include()
    }
  })
  return (x, z, r, head = Infinity) => {
    let top = background
    if (walking && head > 0 && head < 8) {
      // 只忽略确定高于整个近裁面的层，边界向外取整。负坐标用最低两位取格内下标。
      let occupied = 0
      for (let i = Math.floor(x-r); i <= Math.floor(x+r); i++) {
        const row = grid.get(cell(i))
        if (!row) continue
        for (let k = Math.floor(z-r); k <= Math.floor(z+r); k++) {
          const layers = row.get(cell(k))?.layers
          if (layers) occupied |= layers[4*(k & 3)+(i & 3)]
        }
      }
      occupied &= -1 >>> (31-Math.floor(head*4))
      return Math.max(top, (32-Math.clz32(occupied))*.25)
    }
    for (let i = cell(x-r); i <= cell(x+r); i++) {
      const row = grid.get(i)
      if (row) for (let k = cell(z-r); k <= cell(z+r); k++) top = Math.max(top, row.get(k)?.top ?? 0)
    }
    return top
  }
}

export function createFlightDepth(T, scene, { walking = false } = {}) {
  const ceiling = roofGrid(T, scene, walking)
  const active = new WeakMap()
  return (camera, flying, climate, closeActor) => {
    const last = active.get(camera)
    if (!walking && !flying && !last) return
    // 宿主可能在穿门或切换视角时主动换裁面。只还原本模块实际写入的值。
    const base = last && last.near === camera.near ? last.base : camera.near
    let near = base
    if (flying) near = aerialNear(camera, base, ceiling, climate, closeActor)
    else if (walking) near = walkingNear(camera, base, ceiling, climate, closeActor, camera.near)
    if (near === base) active.delete(camera)
    else if (last?.near !== near || last.base !== base) active.set(camera, { base, near })
    if (camera.near !== near) {
      camera.near = near
      camera.updateProjectionMatrix()
    }
  }
}
