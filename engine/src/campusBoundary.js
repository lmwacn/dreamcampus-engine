// 校界、沿墙可活动的距离和校门附近的街区独立定义。坐标单位为米，边线算在区域内。
function polygon(points) {
  if (!Array.isArray(points) || points.length < 3 ||
      !points.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)))
    throw new TypeError('校界多边形需要至少三个有限的 [x, z] 坐标')
  const edges = []
  let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity, area = 0
  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i], [u, v] = points[(i + 1) % points.length]
    const dx = u - x, dz = v - z
    if (!dx && !dz) continue
    l = Math.min(l, x)
    r = Math.max(r, x)
    t = Math.min(t, z)
    b = Math.max(b, z)
    area += x * v - z * u
    edges.push({ x, z, v, dx, dz, length2: dx * dx + dz * dz })
  }
  if (!area) throw new RangeError('校界多边形面积为零')

  // 投影截在两端点，斜墙、凹角和凸角都按到最近线段的真实距离计算。
  function near(x, z, radius = .32) {
    const limit = radius * radius
    for (const edge of edges) {
      const a = x - edge.x, c = z - edge.z
      const k = Math.max(0, Math.min(1, (a * edge.dx + c * edge.dz) / edge.length2))
      const u = a - k * edge.dx, v = c - k * edge.dz
      if (u * u + v * v <= limit) return true
    }
    return false
  }
  function inside(x, z) {
    if (x < l || x > r || z < t || z > b) return false
    let hit = false
    for (const edge of edges) {
      if ((edge.z > z) !== (edge.v > z) && x < edge.x + (z - edge.z) * edge.dx / edge.dz) hit = !hit
    }
    return hit || near(x, z, 1e-9)
  }
  return { bounds: [l, r, t, b], inside, near }
}

export function campusBoundary({ outline, margin = 0, extensions = [] }) {
  if (!Number.isFinite(margin) || margin < 0) throw new RangeError('校外延伸距离须为非负有限数')
  const { bounds: [l, r, t, b], inside, near } = polygon(outline)
  const streets = extensions.map(polygon)
  const bounds = [l - margin, r + margin, t - margin, b + margin]
  for (const street of streets) {
    const [left, right, top, bottom] = street.bounds
    bounds[0] = Math.min(bounds[0], left)
    bounds[1] = Math.max(bounds[1], right)
    bounds[2] = Math.min(bounds[2], top)
    bounds[3] = Math.max(bounds[3], bottom)
  }
  function contains(x, z) {
    if (!(x >= bounds[0] && x <= bounds[1] && z >= bounds[2] && z <= bounds[3])) return false
    if (inside(x, z) || (margin > 0 && near(x, z, margin))) return true
    for (const street of streets) if (street.inside(x, z)) return true
    return false
  }
  return { bounds, contains, inside, atFence: near }
}
