import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three'
import { buildCampusPlan } from '../src/construction.js'
import { createRoomLight } from '../src/roomLight.js'

const room = {
  minX: 0, minZ: 0, maxX: 12, maxZ: 8,
  windows: [[.5, 0, 3.5, 0, .94, 2.84], [8.5, 0, 11.5, 0, .94, 2.84]],
  lamps: [[7.1, 5, 8.9, 5, 3.26]],
}
const compile = (mat, kind = 'lambert') => {
  const shader = { ...T.ShaderLib[kind], uniforms: {} }
  mat.onBeforeCompile(shader)
  return shader
}
function sample(map, x, z) {
  const { data, width, height } = map.image
  const k = 4*(Math.round((width-1)*x/12) + width*Math.round((height-1)*z/8))
  return [...data.slice(k, k+4)]
}

test('窗间实体墙挡住采光，灯下和走道照度不同，无光源的房间不发亮', () => {
  const { map } = createRoomLight(T, [room])
  const window = sample(map, 2, 1), wall = sample(map, 6, 1), rear = sample(map, 2, 7)
  assert.ok(window[0] > wall[0] * 2 && window[0] > rear[0] * 2)
  assert.ok(window[3] < 127 && Math.abs(window[2]-127) < 20)
  assert.ok(sample(map, 8, 5)[1] > sample(map, 4, 5)[1] * 3)
  const empty = createRoomLight(T, [{ ...room, windows: [], lamps: [] }])
  assert.deepEqual(sample(empty.map, 6, 4).slice(0, 2), [0, 0])
})

test('多层与同向平移的教室共用采光图，窗向改变后另占一格，同批室外实例不取样', () => {
  const translated = { ...room, minX: 40, maxX: 52,
    windows: room.windows.map(([x,z,u,v,a,b]) => [x+40,z,u+40,v,a,b]),
    lamps: [[47.1, 5, 48.9, 5, 3.26]] }
  const east = { ...room, windows: [[12, 3, 12, 6, .94, 2.84]] }
  const field = createRoomLight(T, [room, translated, east])
  const geometry = new T.BoxGeometry(), mat = new T.MeshLambertMaterial()
  const mesh = new T.InstancedMesh(geometry, mat, 5)
  field.bind(mesh, [room, room, translated, east, null])
  assert.equal(field.map.image.data.byteLength, 2*48*28*4)
  assert.equal(geometry.attributes.campusRoomRect, undefined)
  const { campusRoomOrigin: origin, campusRoomRect: rect } = mesh.geometry.attributes
  assert.equal(origin.getX(0), origin.getX(1))
  assert.equal(origin.getX(1), origin.getX(2))
  assert.notEqual(origin.getX(2), origin.getX(3))
  assert.equal(rect.getX(2), 40)
  assert.ok(origin.getX(4) < 0)
  const shader = compile(mat)
  assert.equal(shader.uniforms.campusRoomMap.value, field.map)
  assert.equal(shader.fragmentShader.match(/textureLod\(campusRoomMap/g).length, 1)
  assert.match(shader.fragmentShader, /lessThanEqual\(vCampusRoom.xy/)
  assert.match(shader.fragmentShader, /reflectedLight.indirectDiffuse \+=/)
  assert.throws(() => field.bind(mesh, [room, room, translated, east, null]), /重复绑定/)
  const other = createRoomLight(T, [east])
  assert.throws(() => other.bind(new T.InstancedMesh(geometry, mat, 1), [east]), /多份采光图/)
})

test('Phong 和 Standard 沿用材质本身的漫反射分量，金属不会额外染色', () => {
  const field = createRoomLight(T, [room])
  for (const [kind, mat] of [['phong', new T.MeshPhongMaterial()], ['standard', new T.MeshStandardMaterial()]]) {
    const mesh = new T.InstancedMesh(new T.BoxGeometry(), mat, 1)
    field.bind(mesh, [room])
    assert.match(compile(mat, kind).fragmentShader, /indirectDiffuse \+= material.diffuseColor/)
  }
})

test('天气和开灯只更新光色，不重新烘焙或逐灯绘制，最后一个材质释放贴图', () => {
  const field = createRoomLight(T, [room])
  const parts = Array.from({ length: 2 }, () => new T.InstancedMesh(new T.BoxGeometry(), new T.MeshLambertMaterial(), 1))
  for (const mesh of parts) field.bind(mesh, [room])
  const { campusWindowLight: sky, campusTubeLight: lamp } = compile(parts[0].material).uniforms
  const version = field.map.version
  field.update({ daylight: 1 }, {})
  const clear = sky.value.clone()
  assert.ok(clear.b > clear.r && lamp.value.r === 0)
  field.update({ daylight: 1 }, { cloud: 1, rain: 1 })
  assert.ok(sky.value.b < clear.b)
  field.update({ daylight: 1, warm: 1 }, {}, .5)
  assert.ok(sky.value.r > sky.value.b && lamp.value.r > 0)
  field.update({ daylight: 0 }, {})
  assert.ok(sky.value.r === 0 && lamp.value.r > lamp.value.b)
  assert.equal(field.map.version, version)
  let disposed = 0
  field.map.addEventListener('dispose', () => disposed++)
  parts[0].material.dispose()
  assert.equal(disposed, 0)
  parts[1].material.dispose()
  assert.equal(disposed, 1)
})

test('模板按实际窗洞和灯管放样，桌面、楼板、讲台共享一次采光与原有表面材质', () => {
  const hall = { id: 'h', kind: 'building', name: '教学楼', x: 0, z: -8, width: 28, depth: 14, floors: 3 }
  const campus = buildCampusPlan(T, { spawn: { x: 0, z: 16 }, objects: [hall] })
  const meshes = campus.scene.children
  const desks = meshes.filter(m => m.material?.color.getHex() === 0xe2b574)
  assert.equal(desks.length, 1)
  assert.equal(desks[0].count, 120)
  const shader = compile(desks[0].material)
  assert.match(shader.fragmentShader, /campusFinishAt/)
  const map = shader.uniforms.campusRoomMap.value
  assert.equal(map.image.data.byteLength, 48*28*4)
  assert.ok(sample(map, 3, 1)[0] > sample(map, 6, 1)[0])
  assert.ok(sample(map, 3, 4)[1] > sample(map, 6, 4)[1])
  const platforms = meshes.filter(m => m.material.customProgramCacheKey().endsWith('/finish/tile/false') ||
    m.material.color.getHex() === 0xae8764)
  assert.ok(platforms.length >= 2)
  for (const m of platforms) assert.equal(compile(m.material).uniforms.campusRoomMap.value, map)
  for (const mat of Object.values(campus.site.surfaces).flat()) assert.doesNotMatch(mat.customProgramCacheKey(), /room-light/)
  assert.equal(meshes.filter(m => m.isLight).length, 0)
  campus.update({ daylight: 0 }, { grass: 0, snow: 0 })
  assert.ok(shader.uniforms.campusTubeLight.value.r > 0)
})

test('拒绝无效边界、零长度光源、错误批次和未登记的房间', () => {
  assert.throws(() => createRoomLight(T, []), /教室/)
  assert.throws(() => createRoomLight(T, [{ ...room, maxX: 0 }]), /范围/)
  assert.throws(() => createRoomLight(T, [{ ...room, lamps: [[0, 0, 0, 0, 2]] }]), /尺寸/)
  assert.throws(() => createRoomLight(T, [{ ...room, windows: [[0, 0, 2, 0, NaN, 2.5]] }]), /端点/)
  const field = createRoomLight(T, [room]), mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshLambertMaterial(), 1)
  assert.throws(() => field.bind(mesh, []), /等长/)
  assert.throws(() => field.bind(mesh, [{ ...room }]), /登记/)
})
