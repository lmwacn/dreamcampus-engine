// 把三角形裁到人物占地内。保留裁剪点的 Y，斜屋顶和拱券不会整片占满包围盒。
// 每条裁边至多新增一个顶点，两个缓冲交替使用。
function clip(input, length, output, axis, side, bound) {
  let n = 0
  for (let i = 0, prev = length - 3; i < length; prev = i, i += 3) {
    const a = side * (input[prev + axis] - bound)
    const b = side * (input[i + axis] - bound)
    if ((a < 0) !== (b < 0)) {
      const t = a / (a - b)
      for (let j = 0; j < 3; j++) output[n++] = input[prev + j] + t * (input[i + j] - input[prev + j])
      // 零半径在同一坐标裁两次，交点回写精确边界可避免舍入误差将整面剔除。
      output[n - 3 + axis] = bound
    }
    if (b >= 0) {
      output[n++] = input[i]
      output[n++] = input[i + 1]
      output[n++] = input[i + 2]
    }
  }
  return n
}

// 静态空间索引只返回与查询点水平重叠的实体区间。楼层、起降和碰头由 Walker 统一处理。
export function volumeIndex({ cell = 3, radius = 0.26 } = {}) {
  if (!Number.isFinite(cell) || cell <= 0 || !Number.isFinite(radius) || radius < 0)
    throw new RangeError('碰撞网格尺寸或半径无效')
  const grid = new Map()
  const a = new Float64Array(24), b = new Float64Array(24)
  function insert(x0, y0, z0, x1, y1, z1, landable, pad, vertices) {
    const left = x0 - pad, right = x1 + pad, near = z0 - pad, far = z1 + pad
    if (!Number.isFinite(left + right + near + far) || !(x0 <= x1 && y0 <= y1 && z0 <= z1 && pad >= 0))
      throw new RangeError('无效的碰撞体范围')
    const item = { left, right, near, far, y0, y1, landable, pad, vertices }
    for (let j = Math.floor(near / cell); j <= Math.floor(far / cell); j++) {
      for (let i = Math.floor(left / cell); i <= Math.floor(right / cell); i++) {
        const key = j * 65536 + i
        let bucket = grid.get(key)
        if (!bucket) grid.set(key, bucket = [])
        bucket.push(item)
      }
    }
  }
  function box(x0, y0, z0, x1, y1, z1, landable = true, pad = radius) {
    insert(x0, y0, z0, x1, y1, z1, landable, pad, null)
  }
  function triangle(p, q, r, landable = true, pad = radius) {
    insert(
      Math.min(p.x, q.x, r.x), Math.min(p.y, q.y, r.y), Math.min(p.z, q.z, r.z),
      Math.max(p.x, q.x, r.x), Math.max(p.y, q.y, r.y), Math.max(p.z, q.z, r.z),
      landable, pad, [p.x, p.y, p.z, q.x, q.y, q.z, r.x, r.y, r.z],
    )
  }
  function query(x, z, add) {
    const bucket = grid.get(Math.floor(z / cell) * 65536 + Math.floor(x / cell))
    if (!bucket) return
    for (const item of bucket) {
      if (x < item.left || x > item.right || z < item.near || z > item.far) continue
      const { vertices, landable, pad } = item
      if (!vertices) {
        add(item.y0, item.y1, landable)
        continue
      }
      let n = clip(vertices, 9, a, 0, 1, x - pad)
      n = clip(a, n, b, 0, -1, x + pad)
      n = clip(b, n, a, 2, 1, z - pad)
      n = clip(a, n, b, 2, -1, z + pad)
      if (!n) continue
      let bottom = b[1], top = b[1]
      for (let i = 4; i < n; i += 3) {
        bottom = Math.min(bottom, b[i])
        top = Math.max(top, b[i])
      }
      add(bottom, top, landable)
    }
  }
  return { box, triangle, query }
}
