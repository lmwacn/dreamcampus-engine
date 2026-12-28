import { bindFinish } from './finishes.js'
import { createPaintTools, createPrimitives, drawHandwriting } from './primitives.js'
import { overlayDepth } from './overlay.js'
import { prepareBoxBatches } from './surfaces.js'
import { createRoomLight } from './roomLight.js'
import { drawGround, drawStructure } from './construction/geometry.js'
import { inspectCampusPlan, layout, radius, rise, steps, within } from './construction/plan.js'

export { assetCatalog, inspectCampusPlan } from './construction/plan.js'

// 同材质、同几何的静态构件合批。颜色材质在场景内共享，多个学校之间没有状态依赖。
function drawing(T, scene, block) {
  const colors = new Map(), batches = new Map()
  const rooms = new Set(), receivers = new Set(), locations = new WeakMap()
  let room
  function receive(value) {
    room = value
    if (room) rooms.add(room)
  }
  function material(color, kind, boxEdges = false) {
    const key = kind ? `${color}/${kind}/${boxEdges}` : color
    if (!colors.has(key)) {
      const base = new T.MeshLambertMaterial({ color })
      colors.set(key, kind ? bindFinish(base, kind, { boxEdges }) : base)
    }
    return colors.get(key)
  }
  const primitives = createPrimitives(T, (geometry, tint, matrix) => {
    const mat = typeof tint === 'number' ? material(tint) : tint
    if (room && mat !== light && mat.isMeshLambertMaterial && !mat.transparent) {
      receivers.add(mat)
      locations.set(matrix, room)
    }
    if (!batches.has(mat)) batches.set(mat, new Map())
    const shapes = batches.get(mat)
    if (!shapes.has(geometry)) shapes.set(geometry, [])
    shapes.get(geometry).push([matrix])
  })
  const { box, panel } = primitives
  function solid(x, y, z, w, h, d, tint) {
    box(x, y, z, w, h, d, tint)
    block(x, y, z, w, h, d)
  }
  // 门牌只用于浏览器展示。无 DOM 的几何与通行检查不需要字体或画布。
  const { lettering, contactShadow, paint } = createPaintTools(T, {
    letteringOptions: overlayDepth('paint', { fixed: true }),
  })
  const signs = new Map()
  let shadow
  function shade(x, y, z, w, d) {
    if (typeof document === 'undefined') return
    shadow ??= contactShadow(overlayDepth('contact'))
    panel(x, y + .004, z, w, d, shadow, 0, -Math.PI / 2)
  }
  function label(text, x, y, z, w, h, color, speed) {
    if (typeof document === 'undefined') return
    const key = [text, w, h, color, speed].join('/')
    if (!signs.has(key)) {
      const width = Math.ceil(128 * w / h)
      if (speed === undefined) signs.set(key, lettering(text, color, 700, width))
      else {
        const map = paint(width, 128, c => drawHandwriting(c, text, width / 2, 64, {
          size: 103, width: width - 12, color, tool: 'chalk', writer: 'geometry', speed,
          align: 'center', baseline: 'middle',
        }))
        signs.set(key, new T.MeshLambertMaterial({
          ...overlayDepth('paint', { fixed: true }), map, side: T.DoubleSide, alphaTest: .25,
        }))
      }
    }
    panel(x, y, z, w, h, signs.get(key))
  }
  const glass = new T.MeshLambertMaterial({ color: 0x42717a, transparent: true, opacity: .54, depthWrite: false })
  const light = material(0xfff2d1), wall = material(0xb66b50)
  const lawn = material(0x7e9b55), paving = material(0xb7b4ac)
  lawn.userData.noCast = paving.userData.noCast = true
  function finish() {
    // 先跨材质检查整批静态实体。截取内部面不影响单独登记的碰撞与通行盒。
    prepareBoxBatches(batches, primitives.cube)
    const field = rooms.size ? createRoomLight(T, [...rooms]) : null
    for (const [mat, shapes] of batches) {
      for (const [geometry, list] of shapes) {
        const mesh = new T.InstancedMesh(geometry, mat, list.length)
        list.forEach(([matrix], i) => mesh.setMatrixAt(i, matrix))
        if (receivers.has(mat)) field.bind(mesh, list.map(([matrix]) => locations.get(matrix)))
        mesh.castShadow = !mat.transparent && !mat.userData.noCast
        mesh.receiveShadow = true
        scene.add(mesh)
      }
    }
    batches.clear()
    return field
  }
  return { ...primitives, material, solid, block, label, shade, glass, light, wall, lawn, paving, receive, finish }
}

function movement(T, bounds, buildings, site) {
  const solids = [], sight = [], roofs = []
  function block(x, y, z, w, h, d, walk = true) {
    const box = new T.Box3().setFromCenterAndSize(new T.Vector3(x, y, z), new T.Vector3(w, h, d))
    sight.push(box)
    if (walk) solids.push(box)
  }
  function heightAt(x, z, margin = 0) {
    let top = 0
    for (const obj of roofs) if (within(obj, x, z, margin)) top = Math.max(top, obj.height)
    return top
  }
  const { minX, minZ, maxX, maxZ } = bounds
  const at = (x, z) => buildings.find(b => within(b, x, z))
  const terrain = {
    contains: (x, z) => minX + radius <= x && x <= maxX - radius && minZ + radius <= z && z <= maxZ - radius,
    height: () => 0,
    roof: (x, z) => heightAt(x, z, radius),
    blocked(x, z, foot, flying) {
      if (flying) {
        const roof = terrain.roof(x, z)
        return roof > 0 && foot < roof + .01
      }
      return solids.some(({ min, max }) => foot + 1.8 > min.y && foot < max.y &&
        x + radius > min.x && x - radius < max.x && z + radius > min.z && z - radius < max.z)
    },
    level(x, z, from) {
      const b = at(x, z)
      let offset = 0, count = b?.floors ?? 1
      if (b && within(b.layout.stage, x, z)) offset = b.layout.stage.height
      else if (b?.stairs) {
        const { stairLeft, start, end } = b.layout
        if (x >= stairLeft && start > z && z > end) {
          offset = Math.ceil((start - z) * steps / (start - end)) * (rise / steps)
          count--
        }
      }
      // 向上至多跨 20 厘米；跳跃存档可向下找到本层，不能穿楼板恢复到下一层。
      const index = Math.floor((from - offset + .2) / rise)
      const foot = offset + index * rise
      return index >= 0 && index < count && from - foot <= 1.3 ? foot : -Infinity
    },
  }
  function roomForPlayer({ x, z, foot, flying }) {
    const b = !flying && at(x, z)
    return b ? site + '/inside/' + b.id + '/' + (Math.round(foot / rise) + 1) : site + '/outside'
  }
  const ray = new T.Ray(), hit = new T.Vector3()
  function clearPath(from, to) {
    if (to.y < .08 || !terrain.contains(to.x, to.z)) return false
    ray.origin.copy(from)
    ray.direction.subVectors(to, from)
    const range = ray.direction.lengthSq()
    if (!range) return true
    ray.direction.normalize()
    return !sight.some(box => ray.intersectBox(box, hit) && ray.origin.distanceToSquared(hit) < range)
  }
  return { terrain, roomForPlayer, clearPath, block, roofs, heightAt }
}

export function buildCampusPlan(T, plan, { view = '', models } = {}) {
  const { bounds, objects, views } = inspectCampusPlan(plan)
  const start = views.find(camera => camera.hash === (view === '' ? 'spawn' : view))
  if (!start) throw new Error('找不到校园机位 ' + view)
  const buildings = objects.filter(obj => obj.kind === 'building').map(b => ({ ...b, layout: layout(b) }))
  const { terrain, roomForPlayer, clearPath, block, roofs, heightAt } = movement(T, bounds, buildings, start.site)
  const scene = new T.Scene()
  scene.fog = new T.Fog(0xc2d3df, 42, 155)
  const kit = drawing(T, scene, block)
  const { glass, light, paving, lawn, wall } = kit
  const { minX, minZ, maxX, maxZ } = bounds
  drawGround(kit, bounds)
  const trees = [], lamps = [], lights = []
  for (const item of objects) {
    const { id, x, z, width, depth, height } = item
    drawStructure(kit, item)
    switch (item.kind) {
      case 'building':
        roofs.push({ x, z, width: width + .46, depth: depth + .46, height })
        roofs.push({ x, z: z + depth / 2 + .7, width: 5.68, depth: 1.82, height: 3.06 })
        break
      case 'tree':
        trees.push([x, -.035, z, height, width / 2])
        kit.shade(x, -.035, z, 2.4, 2.4)
        block(x, 1.5, z, .4, 3, .4)
        roofs.push(item)
        break
      case 'lamp': {
        const lamp = new T.PointLight(0xffdfab, 0, 10)
        lamp.position.set(x, 3.14, z)
        lights.push(lamp)
        lamps.push([x, z, 5, 3.45])
        scene.add(lamp)
        block(x, 1.7, z, .3, 3.4, .3)
        roofs.push(item)
        break
      }
      case 'bench':
        block(x, height / 2, z, width, height, depth)
        roofs.push(item)
        break
      case 'model': {
        const model = models?.get(id)
        if (!model) throw new Error(id + ' 缺少已加载模型 ' + item.src)
        // 旋转和缩放后的真实尺寸只有加载模型后才能确定，显式碰撞盒也可能更大。
        for (const extent of [model.bounds, model.box]) {
          if (!extent) continue
          const { x, z, width, depth } = extent
          if (x - width/2 < minX || x + width/2 > maxX || z - depth/2 < minZ || z + depth/2 > maxZ)
            throw new RangeError(id + ' 模型或碰撞盒超出校园边界')
        }
        const b = model.box
        if (b) {
          block(b.x, b.y + b.height / 2, b.z, b.width, b.height, b.depth)
          roofs.push({ ...b, height: b.y + b.height })
        }
        scene.add(model.object)
        break
      }
    }
  }
  const roomLight = kit.finish()
  for (const { id, x, z, foot } of views) {
    if (!terrain.contains(x, z) || terrain.level(x, z, foot) !== foot || terrain.blocked(x, z, foot, false))
      throw new RangeError('机位 ' + id + ' 无法站立，检查边界、脚底高度与障碍物，坐标 ' + [x, foot, z])
  }
  const site = { trees, lamps, heightAt, surfaces: { glass: [glass], paving: [paving], lawn: [lawn], facade: [wall] } }
  const soil = new T.Color(0xa18c57)
  function update(clock, climate) {
    const night = 1 - clock.daylight
    roomLight?.update(clock, climate, night)
    for (const lamp of lights) lamp.intensity = 26 * night
    light.emissive.setRGB(1, .82, .54).multiplyScalar(night * 2 + .1)
    glass.emissive.setRGB(1, .78, .48).multiplyScalar(night * .3)
    // 分布式积雪由室外地面材质统一处理，季节只改变积雪下的草色。
    lawn.color.setHex(0x7e9b55).lerp(soil, Math.max(0, -climate.grass))
  }
  const { x, z, foot, yaw, pitch } = start
  return { scene, spawn: { x, z, foot, yaw, pitch }, terrain, roomForPlayer, clearPath, site, update }
}
