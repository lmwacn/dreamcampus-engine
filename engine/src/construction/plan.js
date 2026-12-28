import { validateModelSpec } from '../models.js'

// 米制尺寸与教学楼剖面只在这里确定。建模、巡检机位和楼层判定共享同一套坐标。
export const rise = 3.6
export const steps = 20
export const radius = .255
const limits = { minX: -50, maxX: 50, minZ: -50, maxZ: 50 }
const common = ['id', 'kind', 'name', 'x', 'z']
const token = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/
const dimensions = {
  tree: { width: 4.8, depth: 4.8, height: 6.2 },
  lamp: { width: .62, depth: .62, height: 3.68 },
  bench: { width: 2.1, depth: .68, height: .92 },
}

export const assetCatalog = [
  { id: 'building', name: '教学楼', description: '正面朝 +Z，带走廊、教室和楼梯。宽至少 16 米，深至少 12 米，1 至 8 层。', example: { width: 28, depth: 14, floors: 3 } },
  { id: 'road', name: '步行道', description: '轴对齐的铺砖道路，width 沿 X 轴，depth 沿 Z 轴。', example: { width: 6, depth: 24 } },
  { id: 'tree', name: '落叶乔木', description: '使用引擎的季节植被，树冠直径 4.8 米。' },
  { id: 'lamp', name: '庭院灯', description: '暖白光灯头，亮度跟随日照。' },
  { id: 'bench', name: '木质长椅', description: '面向 +Z 的双人座，宽 2.1 米。' },
  { id: 'model', name: '本地 GLB 模型', description: '由学校提供模型，可配置朝向、缩放和碰撞盒。' },
]

function checkKeys(value, keys, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(where + ' 须为对象')
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new RangeError(where + ' 未知字段 ' + key)
  }
}

function checkId(id, where) {
  if (typeof id !== 'string' || !token.test(id))
    throw new RangeError(where + ' 须由 1 至 32 位字母、数字、下划线或连字符组成，以字母或数字开头')
}

function checkPoint({ x, z }, bounds, where) {
  if (![x, z].every(Number.isFinite) || x < bounds.minX || z < bounds.minZ || x > bounds.maxX || z > bounds.maxZ)
    throw new RangeError(where + ' 的 x、z 须为边界内的米制坐标')
}

function checkName(name, where) {
  if (typeof name !== 'string' || !name.trim() || /[\u0000-\u001f]/u.test(name))
    throw new TypeError(where + ' 的 name 须为非空单行文字')
}

export function layout(building) {
  const { x, z, width, depth } = building
  const left = x - width / 2, right = x + width / 2
  const back = z - depth / 2, front = z + depth / 2
  const stairLeft = right - 2.6, partition = right - 5.1
  const start = front - 3.4, end = start - 6
  const classroomX = (left + partition) / 2
  const stage = { x: classroomX, z: back + 1.65, width: 7.2, depth: 2.9, height: .14 }
  return { left, right, back, front, stairLeft, stairX: stairLeft + 1.2,
    start, end, partition, classroomX, stage }
}

export function within(box, x, z, margin = 0) {
  return Math.abs(x - box.x) <= box.width / 2 + margin && Math.abs(z - box.z) <= box.depth / 2 + margin
}

function describe(item, i, bounds, site) {
  const where = 'objects[' + i + ']'
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError(where + ' 须为对象')
  const { id, kind, name, width, depth, floors } = item
  checkId(id, where + '.id')
  checkName(name, id)
  checkPoint(item, bounds, id)
  const index = { ...item, site, source: 'src/campus.plan.json' }
  if (kind === 'model') {
    validateModelSpec(item)
    return index
  }
  if (kind === 'building' || kind === 'road') {
    checkKeys(item, [...common, 'width', 'depth', ...(kind === 'building' ? ['floors'] : [])], id)
    if (![width, depth].every(n => Number.isFinite(n) && n > 0))
      throw new RangeError(id + ' 的 width、depth 须为正数')
    if (kind === 'building') {
      if (width < 16 || depth < 12 || !Number.isInteger(floors) || floors < 1 || floors > 8)
        throw new RangeError(id + ' 的教学楼须宽至少 16 米、深至少 12 米，floors 为 1 至 8 的整数')
      const { front, stairX, start, end, partition } = layout(item)
      index.height = rise * floors + .35
      index.floorHeight = rise
      index.entrance = { x: item.x, z: front }
      if (floors > 1) index.stairs = { x: stairX, startZ: start, endZ: end, returnX: partition + 1.2 }
    }
  } else {
    if (typeof kind !== 'string' || !Object.hasOwn(dimensions, kind)) throw new RangeError(id + ' 未知构件 kind=' + kind)
    checkKeys(item, common, id)
    Object.assign(index, dimensions[kind])
  }
  for (const side of [-.5, .5]) {
    checkPoint({ x: item.x + side * index.width, z: item.z + side * index.depth }, bounds, id)
  }
  return index
}

export function inspectCampusPlan(plan) {
  checkKeys(plan, ['site', 'bounds', 'spawn', 'objects'], 'campus.plan.json')
  const { site = 'main', bounds = limits, spawn } = plan
  checkId(site, 'site')
  checkKeys(bounds, Object.keys(limits), 'bounds')
  if (!Object.keys(limits).every(k => Number.isFinite(bounds[k]) && Math.abs(bounds[k]) <= 8192)
    || bounds.maxX <= bounds.minX || bounds.maxZ <= bounds.minZ)
    throw new RangeError('bounds 须在 ±8192 米内，且 maxX、maxZ 分别大于 minX、minZ')
  checkKeys(spawn, ['x', 'z', 'pitch', 'yaw'], 'spawn')
  checkPoint(spawn, bounds, 'spawn')
  const { pitch = 0, yaw = 0 } = spawn
  if (![pitch, yaw].every(Number.isFinite) || Math.abs(pitch) > Math.PI / 2)
    throw new RangeError('spawn 的 yaw、pitch 须为弧度，pitch 不得超过 ±π/2')
  if (!Array.isArray(plan.objects)) throw new TypeError('objects 须为构件数组')
  const ids = new Set(), buildings = []
  const views = [{ id: 'spawn', name: '出生点', site, hash: 'spawn', ...spawn, pitch, yaw, foot: 0 }]
  const objects = plan.objects.map((item, i) => {
    const obj = describe(item, i, bounds, site)
    if (ids.has(obj.id)) throw new Error('重复的构件 id ' + obj.id)
    ids.add(obj.id)
    if (obj.kind === 'building') {
      for (const b of buildings) {
        if (Math.abs(obj.x - b.x) < (obj.width + b.width) / 2 && Math.abs(obj.z - b.z) < (obj.depth + b.depth) / 2)
          throw new Error(obj.id + ' 与 ' + b.id + ' 的教学楼重叠')
      }
      buildings.push(obj)
      const { classroomX, start } = layout(obj)
      for (let level = 1; level <= obj.floors; level++) {
        const id = obj.id + '-' + level
        views.push({ id, name: obj.name + ' ' + level + ' 楼教室', site, hash: id, objectId: obj.id, floor: level,
          x: classroomX, z: start - .9, foot: (level - 1) * rise, yaw: 0, pitch: -.11 })
      }
    }
    return obj
  })
  return { objects, views, bounds: { ...bounds } }
}
