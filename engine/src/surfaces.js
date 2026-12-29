import { canCut, remaining, cutGeometry } from './surfaceCuts.js'

// 校园坐标以米计。只判定平行、同向的实体面；共边、背靠背和隔空的面不能互相裁掉。
const tolerance = .005, minArea = .25, epsilon = 1e-7
const names = ['+X', '-X', '+Y', '-Y', '+Z', '-Z']

// 静态声明使用与三校 box/panel 一致的 YXZ 旋转。每个带符号的轴属于原盒子的哪一面，
// 会决定实例需要跳过哪一组索引。斜放的盒子不能用外包围盒代替。
function axesOf({ ry = 0, rx = 0, rz = 0 }) {
  const axes = [1, 2, 3]
  for (const [angle, i, j] of [[rz,0,1], [rx,1,2], [ry,2,0]]) {
    const angleSteps = angle / (Math.PI / 2), steps = Math.round(angleSteps)
    if (!Number.isFinite(angle) || Math.abs(angleSteps - steps) > 1e-9) return
    const turns = (steps % 4 + 4) % 4
    for (let k = 0; k < turns; k++) {
      const old = axes[i]
      axes[i] = -axes[j]
      axes[j] = old
    }
  }
  return axes
}

function addFaces(buckets, part, point, size, axes) {
  const world = axes.map(axis => size[Math.abs(axis) - 1])
  for (let i = 0; i < 3; i++) {
    const u = (i + 1) % 3, v = (i + 2) % 3
    if (world[u] * world[v] < minArea) continue
    for (const sign of [1, -1]) {
      const local = axes[i] * sign
      if (!world[i] && local !== 3) continue // 单面板朝局部 +Z
      const plane = point[i] * sign + world[i] / 2
      const face = i * 2 + (sign < 0 ? 1 : 0)
      const layer = Math.floor(plane / (tolerance + epsilon))
      const rows = buckets[face]
      if (!rows.has(layer)) rows.set(layer, [])
      rows.get(layer).push({
        part, plane, depth: world[i], bit: 1 << ((Math.abs(local) - 1) * 2 + (local < 0 ? 1 : 0)),
        l: point[u] - world[u] / 2, r: point[u] + world[u] / 2,
        t: point[v] - world[v] / 2, b: point[v] + world[v] / 2,
      })
    }
  }
}

function compare(first, second, face, visit) {
  const a = first.plane <= second.plane ? first : second, b = a === first ? second : first
  const gap = b.plane - a.plane
  if (gap > tolerance + epsilon) return
  const width = Math.min(a.r, b.r) - Math.max(a.l, b.l)
  const height = Math.min(a.b, b.b) - Math.max(a.t, b.t)
  if (width <= 0 || height <= 0 || width * height < minArea) return
  // 覆盖区必须在实体内部。齐平时不能猜哪种饰面在外，悬空的薄板也不能封住背面。
  const embedded = gap > epsilon && a.depth > 0 && b.depth - gap > epsilon
  visit(a, b, face, gap, width * height, embedded)
}

const bins = () => names.map(() => new Map())
function pairs(buckets, visit) {
  for (const [face, layers] of buckets.entries()) {
    for (const rows of layers.values()) rows.sort((a, b) => a.l - b.l)
    for (const [key, rows] of layers) {
      const next = layers.get(key + 1)
      let start = 0
      for (let i = 0; i < rows.length; i++) {
        const a = rows[i]
        for (let j = i + 1; j < rows.length && rows[j].l < a.r; j++) compare(a, rows[j], face, visit)
        if (!next) continue
        while (start < next.length && next[start].r <= a.l) start++
        for (let j = start; j < next.length && next[j].l < a.r; j++) compare(a, next[j], face, visit)
      }
    }
  }
}

// 从左向右扫。当前竖条必须从上到下连成一片，走到其中最先结束的矩形右边再复核。
// 只看总面积或外包围盒会漏掉窗洞、转角和两块墙板中间的缝。
function coversTogether(face, walls) {
  if (walls.length < 2) return false
  walls.sort((a, b) => a.t - b.t)
  let x = face.l
  do {
    let bottom = face.t, right = face.r
    for (const wall of walls) {
      if (wall.t > bottom + epsilon) return false
      if (wall.l > x + epsilon || wall.r <= x || wall.b <= bottom) continue
      bottom = wall.b
      right = Math.min(right, wall.r)
      if (bottom >= face.b - epsilon) break
    }
    if (bottom < face.b - epsilon) return false
    x = right
  } while (x < face.r - epsilon)
  return true
}

function coveredFaces(buckets, compatible, record) {
  const covered = new Set(), partial = new Map()
  pairs(buckets, (a, b, face, gap, area, embedded) => {
    record?.(a, b, face, gap, area, embedded)
    if (!embedded || covered.has(a) || (compatible && !compatible(a.part, b.part))) return
    if (a.l >= b.l - epsilon && a.r <= b.r + epsilon && a.t >= b.t - epsilon && a.b <= b.b + epsilon) {
      covered.add(a)
      partial.delete(a)
    } else {
      if (!partial.has(a)) partial.set(a, [])
      partial.get(a).push(b)
    }
  })
  for (const [face, walls] of partial) if (coversTogether(face, walls)) covered.add(face)
  return covered
}

export function inspectSurfaces(parts) {
  const buckets = bins(), result = []
  for (const part of parts) {
    const { x, y, z, w, h, d } = part
    if (![x,y,z,w,h,d].every(Number.isFinite) || w <= 0 || h <= 0 || d < 0)
      throw new RangeError('表面位置及尺寸无效')
    const axes = axesOf(part)
    if (axes) addFaces(buckets, part, [x,y,z], [w,h,d], axes)
  }
  const covered = coveredFaces(buckets, null, (a, b, face, gap, area, embedded) => {
    result.push({ a, b, face, gap, area, embedded })
  })
  return result.map(({ a, b, face, gap, area, embedded }) => {
    const i = face >> 1, center = []
    center[i] = (a.plane + b.plane) / 2 * (face % 2 ? -1 : 1)
    center[(i+1)%3] = (Math.max(a.l, b.l) + Math.min(a.r, b.r)) / 2
    center[(i+2)%3] = (Math.max(a.t, b.t) + Math.min(a.b, b.b)) / 2
    return { a: a.part, b: b.part, face: names[face], center, gap, area,
      action: embedded && covered.has(a) ? 'covered' : 'review' }
  })
}

// 运行期直接读合批前的单位盒变换，不用源码猜坐标。铰链、分级隐藏、镂空和贴花不充当遮挡物。
function solid(mat) {
  // 仅接收 Three 默认的 FrontSide 与 LessEqualDepth，不把透射玻璃和深度模板当实墙。
  return mat?.visible && mat.depthTest && mat.depthFunc === 3 && mat.depthWrite && mat.colorWrite && mat.side === 0 &&
    !mat.wireframe && !mat.transmission && !mat.stencilWrite && !mat.alphaHash && !mat.transparent &&
    mat.opacity === 1 && !mat.alphaTest && !mat.alphaMap && !mat.displacementMap &&
    !mat.polygonOffset && !mat.clippingPlanes?.length && !mat.isShaderMaterial &&
    !mat.userData.detailReach && !mat.userData.linked && !mat.userData.keepFaces
}

function addBox(buckets, part, matrix) {
  const m = matrix.elements, axes = [], size = []
  for (let i = 0; i < 3; i++) {
    const k = i * 4
    for (let j = 0; j < 3; j++) {
      const val = m[k+j]
      if (Math.abs(val) < 1e-9) continue
      if (axes[j] || size[i]) return
      axes[j] = (i + 1) * Math.sign(val)
      size[i] = Math.abs(val)
    }
    if (!size[i]) return
  }
  if (Math.max(size[0]*size[1], size[0]*size[2], size[1]*size[2]) < minArea) return
  if (matrix.determinant() <= 0) return
  addFaces(buckets, part, [m[12],m[13],m[14]], size, axes)
}

function hiddenFaces(buckets, compatible, record) {
  const hidden = new Map()
  for (const { part, bit } of coveredFaces(buckets, compatible, record))
    hidden.set(part, (hidden.get(part) ?? 0) | bit)
  return hidden
}

// 只改索引，不动盒子的位置、法线、UV、侧面和底面。每种删面组合共享一份几何。
const variants = new WeakMap(), sources = new WeakMap()
const batchCuts = new WeakSet()
export function isBoxVariant(geometry, cube) {
  return geometry === cube || sources.get(geometry) === cube
}

// 整批卸载时使用。Three 的实例只释放自己的矩阵和颜色，裁剪出的几何仍需单独释放。
// 同批次不同材质可能共用一份裁剪几何，单位盒和跨批次复用的整面变体不在集合内。
export function disposeBatchInstance(mesh) {
  mesh.dispose()
  if (batchCuts.delete(mesh.geometry)) mesh.geometry.dispose()
}

function exposed(cube, mask) {
  if (!variants.has(cube)) variants.set(cube, new Map())
  const cache = variants.get(cube)
  if (!cache.has(mask)) {
    const geometry = cube.clone(), index = []
    geometry.clearGroups()
    for (const {start,count,materialIndex} of cube.groups) {
      if (mask & (1 << materialIndex)) continue
      geometry.addGroup(index.length,count,materialIndex)
      for (let k = start; k < start + count; k++) index.push(cube.index.getX(k))
    }
    geometry.setIndex(index)
    geometry.userData = { ...cube.userData, shared:true }
    sources.set(geometry, cube)
    cache.set(mask, geometry)
  }
  return cache.get(mask)
}

function checkCube(cube) {
  const p = cube.parameters
  // 平移或扭曲顶点并不会改变 BoxGeometry.parameters。核实每组的平面和四角。
  const position = cube.attributes.position
  function face({ start, count, materialIndex }, i) {
    if (materialIndex !== i || count < 6) return false
    const axis = i >> 1
    let corners = 0
    for (let k = start; k < start + count; k++) {
      const v = cube.index.getX(k)
      if (position.getComponent(v, axis) !== (i % 2 ? -.5 : .5)) return false
      const x = position.getComponent(v, (axis+1)%3), y = position.getComponent(v, (axis+2)%3)
      if (Math.abs(x) > .5 || Math.abs(y) > .5) return false
      if (Math.abs(x) === .5 && Math.abs(y) === .5) corners |= 1 << ((x > 0 ? 2 : 0) + (y > 0 ? 1 : 0))
    }
    return corners === 15
  }
  if (cube.type !== 'BoxGeometry' || p.width !== 1 || p.height !== 1 || p.depth !== 1 ||
      cube.groups.length !== 6 || !cube.index || cube.drawRange.start !== 0 ||
      cube.drawRange.count < cube.index.count || !cube.groups.every(face))
    throw new TypeError('合批去面需要使用居中、未变形的单位 BoxGeometry')
}

// 三校通用的材质 → 几何 → [矩阵, 颜色, 活动绑定]。必须在分区、绑定对象索引之前调用。
export function prepareBoxBatches(groups, cube, permanent) {
  checkCube(cube)
  const buckets = bins(), noShadow = new Set()
  for (const [material, shapes] of groups) {
    const items = shapes.get(cube)
    if (!items || !solid(material)) continue
    for (const item of items) {
      if (item[2] || (permanent && !permanent(item[0], material, items.length))) continue
      if (material.userData.noCast) noShadow.add(item)
      addBox(buckets, item, item[0])
    }
  }
  const compatible = (a, b) => noShadow.has(a) || !noShadow.has(b)
  const flush = new Map()
  // 齐平的小构件（饰条、柱脚等）应露在主体外。用整个盒的体积排序，
  // 避免一道薄而长的墙盖掉较厚的柱脚，也使多个面相交时先后关系一致。
  const volume = f => f.depth * (f.r-f.l) * (f.b-f.t)
  function contact(a, b, face, gap) {
    if (gap > epsilon || Math.abs(a.depth-b.depth) <= epsilon) return
    const va = volume(a), vb = volume(b)
    if (Math.abs(va-vb) <= epsilon * Math.max(va,vb)) return
    const [base, cover] = va > vb ? [a,b] : [b,a]
    if (!compatible(base.part, cover.part)) return
    if (!flush.has(base)) flush.set(base, { axis:face >> 1, covers:[] })
    flush.get(base).covers.push(cover)
  }
  const hidden = hiddenFaces(buckets, compatible, canCut(cube) ? contact : undefined)
  const cuts = new Map(), cache = new Map()
  for (const [face, overlap] of flush) {
    const {part, bit} = face, mask = hidden.get(part) ?? 0
    if (mask & bit) continue
    const pieces = remaining(cube, face, overlap, epsilon)
    if (pieces.length) {
      if (!cuts.has(part)) cuts.set(part, [])
      cuts.get(part)[Math.log2(bit)] = pieces
    }
    hidden.set(part, pieces.length ? mask : mask | bit)
  }
  if (!hidden.size) return 0
  function variant(mask, pieces) {
    if (!pieces) return exposed(cube,mask)
    const key = JSON.stringify([mask, pieces])
    if (!cache.has(key)) {
      const geometry = cutGeometry(cube, mask, pieces)
      sources.set(geometry, cube)
      batchCuts.add(geometry)
      cache.set(key, geometry)
    }
    return cache.get(key)
  }
  for (const shapes of groups.values()) {
    const items = shapes.get(cube)
    if (!items) continue
    let keep = 0
    for (const item of items) {
      const mask = hidden.get(item)
      if (mask === undefined) items[keep++] = item
      else if (mask !== 63) {
        const shape = variant(mask,cuts.get(item))
        if (!shapes.has(shape)) shapes.set(shape,[])
        shapes.get(shape).push(item)
      }
    }
    items.length = keep
    if (!keep) shapes.delete(cube)
  }
  return hidden.size
}

// 未合批的建校模板。只检查明确交给引擎的同级静态物体，不遍历活动子树。
export function prepareStaticBoxes(meshes, cube) {
  checkCube(cube)
  const buckets = bins()
  for (const mesh of meshes) {
    if (!mesh.visible || mesh.isInstancedMesh || mesh.geometry !== cube || !solid(mesh.material)) continue
    if (mesh.matrixAutoUpdate) mesh.updateMatrix()
    addBox(buckets, mesh, mesh.matrix)
  }
  const hidden = hiddenFaces(buckets, (a,b) => a.parent === b.parent &&
    (a.layers.mask & b.layers.mask) === a.layers.mask && (!a.castShadow || b.castShadow))
  for (const [mesh, mask] of hidden) mesh.geometry = exposed(cube,mask)
  return hidden.size
}
