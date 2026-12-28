// 只切标准单位盒。细分过的盒子、自定义顶点属性和变形目标沿用整面遮挡判断。
export function canCut(cube) {
  const { position, normal, uv } = cube.attributes
  return position.count === 24 && normal?.count === 24 && uv?.count === 24 &&
    position.itemSize === 3 && normal.itemSize === 3 && uv.itemSize === 2 &&
    Object.keys(cube.attributes).length === 3 && !Object.keys(cube.morphAttributes).length &&
    [position, normal, uv].every(a => !a.isInterleavedBufferAttribute && !a.normalized && a.array instanceof Float32Array) &&
    cube.groups.every(({ start, count }) => count === 6 &&
      [0,2,1,2,3,1].every((offset, i) => cube.index.getX(start + i) === cube.index.getX(start) + offset))
}

// 从原矩形中扣掉交集。左右两块到顶到底，上下两块只取交集宽度，不会重复铺面。
function subtract(rect, cover, out) {
  const { l, r, t, b } = rect
  const x = Math.max(l, cover.l), end = Math.min(r, cover.r)
  const y = Math.max(t, cover.t), bottom = Math.min(b, cover.b)
  if (x >= end || y >= bottom) return out.push(rect)
  if (l < x) out.push({ l, r:x, t, b })
  if (end < r) out.push({ l:end, r, t, b })
  if (t < y) out.push({ l:x, r:end, t, b:y })
  if (bottom < b) out.push({ l:x, r:end, t:bottom, b })
}

// 把世界坐标的裁剪范围投到原面两条边上。保留原来的局部朝向，反向和转角墙也能共用几何。
function edgeRange(cube, face, axis, neighbor) {
  const start = cube.index.getX(cube.groups[Math.log2(face.bit)].start)
  const p = cube.attributes.position, m = face.part[0].elements
  for (let i = 0; i < 3; i++) {
    const delta = p.getComponent(start + neighbor, i) - p.getComponent(start, i)
    if (!delta) continue
    const u = m[4*i + (axis+1)%3], v = m[4*i + (axis+2)%3]
    const horizontal = Math.abs(u) > Math.abs(v)
    const [low, high] = horizontal ? ['l','r'] : ['t','b']
    const reversed = (horizontal ? u : v) * delta < 0
    const span = face[high] - face[low]
    return rect => reversed
      ? [(face[high]-rect[high])/span, (face[high]-rect[low])/span]
      : [(rect[low]-face[low])/span, (rect[high]-face[low])/span]
  }
  throw new TypeError('单位盒面缺少有效的边')
}

export function remaining(cube, face, { axis, covers }, epsilon) {
  let parts = [face]
  for (const cover of covers) {
    const next = []
    for (const part of parts) subtract(part, cover, next)
    parts = next
  }
  const u = edgeRange(cube, face, axis, 1), v = edgeRange(cube, face, axis, 2)
  return parts.filter(p => p.r-p.l > epsilon && p.b-p.t > epsilon)
    .map(p => [...u(p), ...v(p)].map(Math.fround))
}

export function cutGeometry(cube, mask, cuts) {
  const shape = cube.clone(), index = []
  const data = Object.entries(cube.attributes).map(([name, attr]) => ({name, attr, values:[...attr.array]}))
  shape.clearGroups()
  for (const { start, count, materialIndex } of cube.groups) {
    if (mask & (1 << materialIndex)) continue
    const begin = index.length, pieces = cuts[materialIndex]
    if (!pieces) {
      for (let k = start; k < start + count; k++) index.push(cube.index.getX(k))
    } else {
      const base = cube.index.getX(start)
      for (const [u0,u1,v0,v1] of pieces) {
        const offset = data[0].values.length / data[0].attr.itemSize
        for (const {attr, values} of data) {
          // 以原面左上角为原点，按同一比例插值坐标、法线和 UV，饰面边缘的纹理不拉伸。
          for (const v of [v0,v1]) for (const u of [u0,u1]) for (let k = 0; k < attr.itemSize; k++) {
            const a = attr.getComponent(base, k)
            values.push(a + u*(attr.getComponent(base+1, k)-a) + v*(attr.getComponent(base+2, k)-a))
          }
        }
        index.push(offset,offset+2,offset+1,offset+2,offset+3,offset+1)
      }
    }
    shape.addGroup(begin, index.length - begin, materialIndex)
  }
  for (const {name, attr, values} of data)
    shape.setAttribute(name, new attr.constructor(new Float32Array(values), attr.itemSize))
  shape.setIndex(index)
  // 裁剪形状只在本批次共用，随楼层卸载释放。
  shape.userData = { ...cube.userData, shared:false }
  return shape
}
