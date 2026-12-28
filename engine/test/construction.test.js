import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { assetCatalog, buildCampusPlan, inspectCampusPlan } from '../src/construction.js'
import { prepareCampusModels } from '../src/models.js'
import { Walker, resumeStop } from '../src/walker.js'
import { monumentGLB } from './fixtures/monument.js'

const hall = { id: 'hall', name: '求知楼', kind: 'building', x: 0, z: -8, width: 28, depth: 14, floors: 3 }
const tree = { id: 'tree', name: '梧桐', kind: 'tree', x: -6, z: 7 }
const plan = {
  spawn: { x: 0, z: 16, pitch: .1 },
  objects: [
    hall, tree,
    { id: 'walk', name: '林荫道', kind: 'road', x: 0, z: 12, width: 6, depth: 26 },
    { id: 'lamp', name: '庭院灯', kind: 'lamp', x: 4, z: 5 },
    { id: 'rest', name: '长椅', kind: 'bench', x: 6, z: 11 },
  ],
}

const almost = (a, b) => assert.ok(Math.abs(a - b) < .00001, a + ' ≠ ' + b)

function walkTo(p, x, z) {
  const dx = x - p.x, dz = z - p.z, distance = Math.hypot(dx, dz)
  if (distance < 1e-6) return
  const count = Math.ceil(distance * 30 / p.speed.runSpeed)
  const dt = distance / p.speed.runSpeed / count
  for (let i = 0; i < count; i++) p.tick(dt, { forward: -dz / distance, right: dx / distance, run: true })
  for (let i = 0; i < 15; i++) p.tick(1 / 30, {})
  almost(p.x, x)
  almost(p.z, z)
  almost(p.y, p.foot + p.eye)
}

function save(player, room) {
  const { x, z, y, eye, pitch, yaw, flying } = player
  return { x, z, y: y - eye, pitch, yaw, flying, scene: room(player) }
}

test('空间索引列出真实入口、楼梯与机位，公开目录包含全部可建造构件', () => {
  const original = structuredClone(plan)
  const { objects, views } = inspectCampusPlan(plan)
  assert.deepEqual(plan, original)
  assert.deepEqual(objects[0].entrance, { x: 0, z: -1 })
  assert.equal(objects.length, plan.objects.length)
  assert.deepEqual(views.map(v => v.hash), ['spawn', 'hall-1', 'hall-2', 'hall-3'])
  assert.deepEqual(views.slice(1).map(v => v.floor), [1, 2, 3])
  assert.ok(objects.every(o => o.site === 'main' && o.source === 'src/campus.plan.json'))
  assert.deepEqual(new Set(assetCatalog.map(entry => entry.id)), new Set([...plan.objects.map(o => o.kind), 'model']))
})

test('从室外进门、跑上各层、通过回廊进教室、原路下楼并退出，可在楼梯和教室恢复', () => {
  for (const building of [hall, { ...hall, x: -4, z: 1, width: 16, depth: 12, floors: 8 }]) {
    const cfg = { site: 'east', spawn: { x: building.x, z: 18 }, objects: [building] }
    const { views, objects: [b] } = inspectCampusPlan(cfg)
    const { x, startZ, endZ, returnX } = b.stairs
    const { roomForPlayer: room, ...campus } = buildCampusPlan(T, cfg)
    const player = new Walker(campus)
    const points = [cfg.spawn]
    function step(x, z) {
      walkTo(player, x, z)
      points.push({ x, z })
    }
    assert.equal(room(player), 'east/outside')
    step(b.entrance.x, startZ + 1)
    assert.equal(room(player), 'east/inside/hall/1')
    assert.equal(player.toggle(), false)
    for (let level = 2; level <= building.floors; level++) {
      step(x, startZ + 1)
      step(x, startZ - 2.15)
      const stairSave = save(player, room)
      almost(resumeStop(player, stairSave, room).foot, player.foot)
      step(x, endZ - .95)
      almost(player.foot, b.floorHeight * (level - 1))
      step(returnX, endZ - .95)
      step(returnX, startZ + 1)
      step(views[level].x, startZ + 1)
      step(views[level].x, views[level].z)
      assert.equal(room(player), 'east/inside/hall/' + level)
      const classroomSave = save(player, room)
      const stop = resumeStop(player, classroomSave, room)
      assert.equal(room(new Walker({ terrain: campus.terrain, spawn: stop })), classroomSave.scene)
      assert.equal(resumeStop(player, { ...classroomSave, scene: 'east/outside' }, room), null)
      step(views[level].x, startZ + 1)
    }
    for (const target of points.reverse()) walkTo(player, target.x, target.z)
    assert.equal(room(player), 'east/outside')
    assert.equal(player.foot, 0)
  }
})

test('相机、昵称和人员不能穿越外墙、楼板或教室家具，空中的房间归属为室外', () => {
  const c = buildCampusPlan(T, plan, { view: 'hall-3' })
  const p = new Walker(c)
  assert.equal(c.roomForPlayer(p), 'main/inside/hall/3')
  const eye = { x: p.x, y: p.y, z: p.z }
  assert.ok(c.clearPath(eye, { ...eye, z: p.z - 1 }))
  assert.ok(!c.clearPath(eye, { ...eye, y: 1.65 }))
  assert.ok(!c.clearPath(eye, { ...eye, z: 4 }))
  p.move(-1, 0, 10)
  assert.ok(p.z > -1.5 && p.z < -1.4)
  assert.ok(c.terrain.blocked(-2.55 + 1.76, -11.2, p.foot, false))
  const a = { x: 0, y: 1.62, z: 3 }, b = { ...a, z: -2 }
  assert.ok(c.clearPath(a, b))
  assert.ok(!c.clearPath({ ...a, x: 6 }, { ...b, x: 6 }))
  assert.equal(c.terrain.blocked(0, -8, 4, true), true)
  assert.equal(c.terrain.blocked(0, -8, 14, true), false)
  assert.equal(c.roomForPlayer({ x: 0, z: -8, foot: 0, flying: true }), 'main/outside')
})

test('讲台有真实标高，正门侧窗、公告板前通道和黑板实墙的空间关系正确', () => {
  const c = buildCampusPlan(T, plan, { view: 'hall-2' })
  const p = new Walker(c)
  const { x } = c.spawn
  p.pitch = 0
  walkTo(p, x, -12.19)
  almost(p.foot, 3.74)
  almost(resumeStop(p, save(p, c.roomForPlayer), c.roomForPlayer).foot, p.foot)
  walkTo(p, x, -11.5)
  almost(p.foot, 3.6)
  assert.equal(c.terrain.blocked(x, -14.95, 3.74, false), true)
  assert.equal(c.terrain.blocked(1.55, -1.1, 0, false), true)
  assert.equal(c.terrain.blocked(0, -3.4, 0, false), false)
})

test('室外设施由同一配置登记，进场、夜灯、降水屋面及多实例状态各自独立', () => {
  const a = buildCampusPlan(T, plan), b = buildCampusPlan(T, plan)
  assert.ok(a.scene.isScene)
  assert.ok(a.scene.children.some(mesh => mesh.isInstancedMesh && mesh.count > 100))
  for (const key of ['lawn', 'paving', 'glass', 'facade']) {
    const meshes = a.scene.children.filter(mesh => a.site.surfaces[key].includes(mesh.material))
    assert.ok(meshes.length && meshes.every(mesh => mesh.receiveShadow && mesh.castShadow === (key === 'facade')))
    if (key === 'glass') assert.ok(meshes.every(mesh => mesh.material.transparent && mesh.geometry.index.count === 36))
  }
  assert.equal(a.site.trees.length, 1)
  assert.equal(a.site.lamps.length, 1)
  for (const item of plan.objects.filter(o => ['tree', 'lamp', 'bench'].includes(o.kind))) {
    assert.ok(a.terrain.blocked(item.x, item.z, 0, false))
    assert.ok(a.terrain.roof(item.x, item.z) > 0)
  }
  assert.ok(!a.terrain.blocked(tree.x + 1, tree.z, 0, false))
  assert.ok(a.terrain.blocked(tree.x + 1, tree.z, 1, true))
  assert.ok(a.site.heightAt(hall.x, hall.z) > 10)
  assert.equal(a.site.heightAt(0, 7), 0)
  a.update({ daylight: 0 }, { grass: -.5, snow: 1 })
  b.update({ daylight: 1 }, { grass: 1, snow: 0 })
  assert.ok(a.scene.children.find(mesh => mesh.isPointLight).intensity > 0)
  assert.equal(b.scene.children.find(mesh => mesh.isPointLight).intensity, 0)
  assert.notEqual(a.site.surfaces.lawn[0].color.getHex(), b.site.surfaces.lawn[0].color.getHex())
})

test('建校方案在跨楼合批时去掉埋入后墙的门柱正面，保留侧面、砖墙与碰撞', () => {
  function campus(z) {
    const south = { ...hall, id: 'south', x: 5.035, z, width: 16, floors: 1 }
    const { scene, terrain } = buildCampusPlan(T, { spawn: { x: 0, z: 20 }, objects: [hall, south] })
    scene.updateMatrixWorld()
    function colors(from, dir, far) {
      const ray = new T.Raycaster(new T.Vector3(...from), new T.Vector3(...dir), 0, far)
      return ray.intersectObject(scene).map(hit => hit.object.material.color.getHex())
    }
    return { terrain, colors }
  }
  const flush = campus(6.11), inset = campus(6.113)
  const front = c => c.colors([-2.18, .45, -.3], [0, 0, -1], .43)
  assert.ok(front(flush).includes(0x344850))
  assert.ok(!front(inset).includes(0x344850))
  assert.ok(front(inset).includes(0xb66b50))
  assert.ok(inset.colors([-3, .45, -.96], [1, 0, 0], .55).includes(0x344850))
  assert.ok(inset.terrain.blocked(-2.18, -.69, 0, false))
  for (let i = 0; i < hall.floors; i++)
    assert.deepEqual(inset.colors([-16, 1.67 + i * 3.6, -4.4], [1, 0, 0], 2.05), [0xb66b50])
})

test('真实 GLB 进入同一套视线、碰撞和飞行净空；显示物可显式关闭碰撞', async () => {
  const spec = { kind: 'model', id: 'art', name: '书脊', src: 'models/art.glb', x: 1, z: 0, yaw: Math.PI / 2 }
  const cfg = { spawn: { x: 1, z: 5 }, objects: [spec, { ...spec, id: 'decor', collision: 'none', x: 5 }] }
  assert.throws(() => buildCampusPlan(T, cfg), /art.*glb/)
  const models = await prepareCampusModels(T, GLTFLoader, cfg, { [spec.src]: monumentGLB() }, { geometryOnly: true })
  const c = buildCampusPlan(T, cfg, { models })
  assert.equal(models.get('art').object.parent, c.scene)
  assert.equal(c.terrain.blocked(1, 1.1, 0, false), true)
  assert.equal(c.terrain.blocked(5, 0, 0, false), false)
  almost(c.terrain.roof(1, 0), 3.5)
  assert.ok(!c.clearPath({ x: 1, y: 1, z: 3 }, { x: 1, y: 1, z: -3 }))
  assert.ok(c.clearPath({ x: 5, y: 1, z: 3 }, { x: 5, y: 1, z: -3 }))
})

test('坐标、楼层、机位、资源 ID 与真实净空在交付前报错', () => {
  const check = item => inspectCampusPlan({ ...plan, objects: [item] })
  for (const [change, pattern] of [
    [{ id: 'a/b' }, /id/], [{ width: 7 }, /16/], [{ depth: -1 }, /depth/], [{ floors: 1.5 }, /floors/],
    [{ x: NaN }, /坐标/], [{ z: 49 }, /坐标/], [{ kind: 'hall' }, /未知构件/], [{ heigt: 5 }, /heigt/],
  ]) assert.throws(() => check({ ...hall, ...change }), pattern)
  assert.throws(() => inspectCampusPlan({ ...plan, objects: [tree, tree] }), /重复/)
  assert.throws(() => inspectCampusPlan({ ...plan, objects: [hall, { ...hall, id: 'other' }] }), /重叠/)
  assert.throws(() => inspectCampusPlan({ ...plan, spawn: { x: 4, z: 7, pitch: 2 } }), /pitch/)
  assert.throws(() => inspectCampusPlan({ ...plan, bounds: { minX: 8 } }), /bounds/)
  assert.throws(() => buildCampusPlan(T, plan, { view: 'hall-5' }), /机位/)
  assert.throws(() => buildCampusPlan(T, { ...plan, spawn: { x: tree.x, z: tree.z } }), /spawn.*无法站立/)
})

test('旋转放大的模型和单独指定的碰撞盒都不能越过校园边界', async () => {
  for (const shape of [
    {x:49.9,yaw:Math.PI/2,scale:3,collision:'none'},
    {x:47,collision:{width:8,height:1,depth:1}},
  ]) {
    const obj = {kind:'model',id:'art',name:'书脊',src:'models/art.glb',z:0,...shape}
    const cfg = {spawn:{x:0,z:0},objects:[obj]}
    const models = await prepareCampusModels(T, GLTFLoader, cfg, {[obj.src]:monumentGLB()})
    assert.throws(() => buildCampusPlan(T,cfg,{models}), /art.*边界/)
  }
})
