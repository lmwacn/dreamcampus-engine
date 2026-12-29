import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { disposeBatchInstance, inspectSurfaces, isBoxVariant, prepareBoxBatches, prepareStaticBoxes } from '@dreamcampus/engine/surfaces'

const cube = new T.BoxGeometry()
const road = { x:0,y:-.04,z:-22,w:34,h:.08,d:199 }
const tile = { x:0,y:-.082,z:-86,w:34,h:.158,d:22 }
function mesh({ x, y, z, w, h, d, ry = 0, rx = 0, rz = 0 }, options) {
  const result = new T.Mesh(cube, new T.MeshStandardMaterial(options))
  result.position.set(x,y,z)
  result.scale.set(w,h,d)
  result.rotation.set(rx,ry,rz,'YXZ')
  result.updateMatrix()
  return result
}

test('唐岛湾的路面只移除下层整块被覆盖的顶面，保留侧面、底面和支承数据', () => {
  const matches = inspectSurfaces([road,tile])
  const [hit] = matches.filter(m => m.action === 'covered')
  assert.equal(hit.a,tile)
  assert.equal(hit.b,road)
  assert.equal(hit.face,'+Y')
  assert.equal(hit.area,748)
  assert.ok(Math.abs(hit.gap-.003)<1e-9)
  assert.equal(matches.filter(m => m.action==='review').length,2)
  const a = mesh(tile), b = mesh(road)
  const before = a.matrix.clone()
  const slots = new Map([[cube,[[a.matrix,42],[mesh({...tile,x:50}).matrix,78]]]])
  const batches = new Map([[a.material,slots],[b.material,new Map([[cube,[[b.matrix]]]])]])
  assert.equal(prepareBoxBatches(batches,cube),1)
  assert.equal(slots.get(cube)[0][1],78)
  const [cut] = [...slots.keys()].filter(m => m !== cube)
  assert.equal(slots.get(cut)[0][1],42)
  assert.deepEqual(cut.groups.map(g => g.materialIndex),[0,1,3,4,5])
  assert.equal(cut.index.count,30)
  assert.equal(cube.index.count,36)
  assert.ok(a.matrix.equals(before))
  assert.deepEqual(cut.attributes.uv.array,cube.attributes.uv.array)
  assert.equal(prepareBoxBatches(batches,cube),0)
  assert.equal(prepareStaticBoxes([a,b],cube),1)
  assert.equal(a.geometry,cut)
  assert.equal(b.geometry,cube)
})

test('正交旋转按原盒子的局部面剔除，同一份几何可在不同方向复用', () => {
  const inner = {x:0,y:0,z:0,w:2,h:2,d:.1}
  const outer = {...inner,w:3,h:3,z:.003}
  for (const ry of [-Math.PI/2,Math.PI,0,Math.PI/2]) for (const rx of [-Math.PI/2,0,Math.PI/2]) {
    const point = new T.Vector3(0,0,.003).applyEuler(new T.Euler(rx,ry,0,'YXZ'))
    const left = {...inner,rx,ry}, right = {...outer,rx,ry,x:point.x,y:point.y,z:point.z}
    const a = mesh(left), b = mesh(right)
    const signs = [point.x,point.y,point.z]
    const axis = signs.findIndex(n => Math.abs(n)>.002)
    assert.equal(inspectSurfaces([left,right]).find(m=>m.action==='covered').face,
      (signs[axis] > 0 ? '+' : '-')+'XYZ'[axis])
    assert.equal(prepareStaticBoxes([a,b],cube),1)
    assert.deepEqual(a.geometry.groups.map(g=>g.materialIndex),[0,1,2,3,5])
  }
})

test('古镇口西区两段墙共同盖住横梁，按整面去除，投影不兼容或缺少一段时保留', () => {
  const beam = { x: 0, y: 10.58, z: -43.76, w: 92.23, h: .19, d: .64 }
  const upper = { x: 0, y: 20.12, z: -43.57, w: 104, h: 19.06, d: .27 }
  const lower = { x: 0, y: 8.28, z: -43.57, w: 92.32, h: 4.76, d: .27 }
  for (const parts of [[beam, upper, lower], [lower, beam, upper]]) {
    const hits = inspectSurfaces(parts).filter(hit => hit.a === beam && hit.face === '+Z')
    assert.equal(hits.length, 2)
    assert.ok(hits.every(hit => hit.action === 'covered'))
  }
  function prepare({ casting = true, include = true } = {}) {
    const a = mesh(beam), b = mesh(upper), c = mesh(lower)
    c.material.userData.noCast = !casting
    const groups = new Map([a, b, c].map(m => [m.material, new Map([[cube, [[m.matrix]]]])]))
    prepareBoxBatches(groups, cube, (_, mat) => include || mat !== c.material)
    return [...groups.get(a.material).keys()][0]
  }
  assert.deepEqual(prepare().groups.map(g => g.materialIndex), [0, 1, 2, 3, 5])
  assert.equal(prepare({ casting: false }), cube)
  assert.equal(prepare({ include: false }), cube)
  for (const mat of [{ transparent: true }, { userData: { keepFaces: true } }]) {
    const support = mesh(beam)
    prepareStaticBoxes([support, mesh(upper), mesh(lower, mat)], cube)
    assert.equal(support.geometry, cube)
  }
})

test('四块拼板按二维范围判定，不能把窗口、窄缝、齐平面或悬空薄片算入遮挡', () => {
  const face = { x: 0, y: 0, z: -.1, w: 6, h: 4, d: .2 }
  const tiles = [-1.5, 1.5].flatMap(x => [-1, 1].map(y => ({ x, y, z: -.017, w: 3, h: 2, d: .04 })))
  const surface = parts => {
    const m = mesh(face)
    prepareStaticBoxes([m, ...parts.map(p => mesh(p))], cube)
    return m.geometry
  }
  const [first, ...rest] = tiles
  assert.equal(surface(tiles).index.count, 30)
  assert.equal(surface([...rest, rest[0]]), cube)
  for (const change of [{ x: first.x - .001 }, { y: first.y - .001 }, { z: -.02 }, { z: .002, d: .002 }]) {
    const parts = [...rest, { ...first, ...change }]
    assert.equal(surface(parts), cube)
    assert.ok(inspectSurfaces([face, ...parts]).filter(hit => hit.a === face).every(hit => hit.action === 'review'))
  }
  // 外围框面积相加超过面板面积，但中央仍留有一扇窗。
  assert.equal(surface([
    { ...first, x: -2, y: 0, w: 2, h: 4 }, { ...first, x: 2, y: 0, w: 2, h: 4 },
    { ...first, x: 0, y: -1.5, w: 6, h: 1 }, { ...first, x: 0, y: 1.5, w: 6, h: 1 },
  ]), cube)
})

test('不同材质共面、悬空、部分相交、斜放、镂空和活动构件均不擅自删面', () => {
  for (const change of [{y:-.043}, {x:.2}, {ry:.1}, {y:-.05}, {y:-.001,h:.002}]) {
    const a = mesh(tile), b = mesh({...road,...change})
    assert.equal(prepareStaticBoxes([a,b],cube),0)
  }
  for (const options of [{transparent:true},{alphaTest:.2},{depthWrite:false},{polygonOffset:true},
    {userData:{keepFaces:true}}, {userData:{detailReach:2}}, {side:T.DoubleSide},
    {wireframe:true}, {alphaHash:true}, {stencilWrite:true}, {depthFunc:T.NeverDepth}]) {
    assert.equal(prepareStaticBoxes([mesh(tile),mesh(road,options)],cube),0)
  }
  const a = mesh(tile), b = mesh(road)
  const glass = mesh(road)
  glass.material = new T.MeshPhysicalMaterial({ transmission:1 })
  assert.equal(prepareStaticBoxes([a,glass],cube),0)
  const moving = new Map([[cube,[[b.matrix,0xffffff,()=>{}]]]])
  assert.equal(prepareBoxBatches(new Map([[a.material,new Map([[cube,[[a.matrix]]]])],[b.material,moving]]),cube),0)
  assert.equal(inspectSurfaces([tile,{...tile,x:34}]).length,0)
  assert.equal(inspectSurfaces([tile,{...tile,ry:Math.PI/6}]).length,0)
  assert.throws(()=>inspectSurfaces([{...tile,z:Infinity}]),RangeError)
})

test('不同桶相邻、跨零点和恰好 5 mm 仍能查出，单面标贴不能删除其支承墙', () => {
  const a = {x:0,y:0,z:-.101,w:3,h:2,d:.2}
  const b = {x:0,y:0,z:.004,w:2,h:1,d:0}
  for (const parts of [[a,b],[b,a]]) {
    const risks = inspectSurfaces(parts)
    assert.equal(risks.length,1)
    assert.equal(risks[0].face,'+Z')
    assert.equal(risks[0].area,2)
    assert.equal(risks[0].action,'review')
  }
  assert.deepEqual(inspectSurfaces([a,{...b,z:.00401}]),[])
})

test('真实遮挡物要在同一层可见，投影和远近切换时也不能消失', () => {
  const a = mesh(tile), b = mesh(road)
  a.castShadow = true
  assert.equal(prepareStaticBoxes([a,b],cube),0)
  b.castShadow = true
  b.layers.set(1)
  assert.equal(prepareStaticBoxes([a,b],cube),0)
  b.layers.enable(0)
  const group = new T.Group()
  group.add(a)
  assert.equal(prepareStaticBoxes([a,b],cube),0)
  group.add(b)
  assert.equal(prepareStaticBoxes([a,b],cube),1)

  const batches = new Map([[a.material,new Map([[cube,[[a.matrix]]]])],
    [b.material,new Map([[cube,[[b.matrix]]]])]])
  assert.equal(prepareBoxBatches(batches,cube,(matrix,mat,count) => count === 1 && mat !== b.material),0)
  b.material.userData.noCast = true
  assert.equal(prepareBoxBatches(batches,cube),0)
  a.material.userData.noCast = true
  assert.equal(prepareBoxBatches(batches,cube),1)
})

test('有变形或索引分组改变的盒子不能误用单位盒算法', () => {
  const reordered = new T.BoxGeometry()
  reordered.groups.reverse()
  const limited = new T.BoxGeometry()
  limited.setDrawRange(0,24)
  for (const shape of [new T.BoxGeometry(1,2,1), new T.BoxGeometry().translate(0,.5,0), reordered, limited]) {
    assert.throws(() => prepareBoxBatches(new Map(),shape),/单位 BoxGeometry/)
  }
})

function batchesOf(meshes, shape = cube) {
  return new Map(meshes.map(m => [m.material, new Map([[shape, [[m.matrix, 0xabcdef]]]])]))
}

test('卸载房间只释放本批次裁剪几何一次，保留共享单位盒、整面变体和其他房间', () => {
  const unit = new T.BoxGeometry()
  const counts = new Map()
  function watch(resource) {
    if (!counts.has(resource)) {
      counts.set(resource,0)
      resource.addEventListener('dispose', () => counts.set(resource,counts.get(resource)+1))
    }
    return resource
  }
  function room() {
    const walls = [0,8].map(x => mesh({x,y:0,z:-.2,w:3,h:3,d:.4}))
    const panels = [0,8].map(x => mesh({x,y:0,z:-.05,w:1,h:1,d:.1}))
    const groups = batchesOf([...walls,...panels],unit)
    prepareBoxBatches(groups,unit)
    const items = [...groups].map(([mat,table]) => {
      const [g] = table.keys()
      return watch(new T.InstancedMesh(watch(g),mat,1))
    })
    assert.equal(items[0].geometry,items[1].geometry)
    assert.notEqual(items[0].geometry,unit)
    return items
  }
  const a = room(), b = room()
  assert.notEqual(a[0].geometry,b[0].geometry)
  a.forEach(disposeBatchInstance)
  assert.ok(a.every(m => counts.get(m) === 1))
  assert.equal(counts.get(a[0].geometry),1)
  assert.equal(counts.get(b[0].geometry),0)
  b.forEach(disposeBatchInstance)
  assert.equal(counts.get(b[0].geometry),1)
  assert.equal(counts.get(unit),0)

  const ground = mesh(tile), batches = batchesOf([ground,mesh(road)],unit)
  prepareBoxBatches(batches,unit)
  const [whole] = batches.get(ground.material).keys()
  assert.notEqual(whole,unit)
  disposeBatchInstance(new T.InstancedMesh(watch(whole),ground.material,1))
  assert.equal(counts.get(whole),0)
})

function areaOn(geometry, side) {
  const group = geometry.groups.find(g => g.materialIndex === side)
  if (!group) return 0
  const { position, normal } = geometry.attributes
  const vertex = i => new T.Vector3().fromBufferAttribute(position, geometry.index.getX(i))
  let area = 0
  for (let i = group.start; i < group.start + group.count; i += 3) {
    const triangle = new T.Triangle(vertex(i), vertex(i+1), vertex(i+2))
    const n = new T.Vector3().fromBufferAttribute(normal, geometry.index.getX(i))
    assert.ok(triangle.getNormal(new T.Vector3()).dot(n) > .999)
    area += triangle.getArea()
  }
  return area
}

test('二中一号楼齐平红墙盖住楼板侧面，两个窄端和红墙外露部分仍可见', () => {
  const floor = mesh({x:-50.435,y:3.628,z:-6.739,w:3.13,h:.204,d:13.122})
  const wall = mesh({x:-51.88,y:3.3775,z:-6.74,w:13.06,h:.705,d:.24,ry:-Math.PI/2})
  for (const pair of [[floor,wall],[wall,floor]]) {
    const groups = batchesOf(pair)
    // 红墙与楼板有两个接触面，转角两面都应保持同样的材质次序。
    assert.equal(prepareBoxBatches(groups,cube),1)
    const [panel] = groups.get(floor.material).keys()
    const [cladding] = groups.get(wall.material).keys()
    assert.ok(isBoxVariant(panel,cube))
    assert.ok(Math.abs(areaOn(panel,1)*13.122 - .062) < 1e-6)
    assert.ok(Math.abs(areaOn(panel,2) - (1 - .24*13.06/(3.13*13.122))) < 1e-6)
    assert.equal(areaOn(cladding,4),1)
    assert.equal(areaOn(cladding,2),1)
    assert.equal(groups.get(floor.material).get(panel)[0][1],0xabcdef)
    assert.equal(prepareBoxBatches(groups,cube),0)
  }
})

test('裁剪按局部方向保留窗洞、纹理和绕序，转角墙共用形状，释放标记彼此独立', () => {
  const unit = new T.BoxGeometry()
  unit.userData.shared = true
  const walls = [], all = []
  for (const ry of [0,Math.PI/2,Math.PI,-Math.PI/2]) {
    const transform = new T.Matrix4().makeRotationY(ry).setPosition(20*walls.length,0,0)
    const part = (x,y,w,h,d) => {
      const item = mesh({x,y,z:-d/2,w,h,d})
      item.matrix.premultiply(transform)
      all.push(item)
      return item
    }
    walls.push(part(0,0,6,4,.6))
    part(-2,0,2,4,.1)
    part(2.5,0,1,4,.1)
    part(0,-1.5,6,1,.1)
    part(0,1,6,2,.1)
  }
  const groups = batchesOf(all,unit)
  assert.equal(prepareBoxBatches(groups,unit),4)
  const [cut] = groups.get(walls[0].material).keys()
  for (const m of walls) assert.ok(groups.get(m.material).has(cut))
  assert.equal(unit.userData.shared,true)
  assert.equal(cut.userData.shared,false)
  assert.ok(Math.abs(areaOn(cut,4)-3/24)<1e-6)
  const {position,uv} = cut.attributes
  const front = cut.groups.find(g => g.materialIndex === 4)
  for (let k = front.start; k < front.start+front.count; k++) {
    const i = cut.index.getX(k)
    const x = position.getX(i), y = position.getY(i)
    assert.ok(x >= -1/6-1e-6 && x <= 2/6+1e-6 && y >= -.25 && y <= 0)
    assert.ok(Math.abs(uv.getX(i)-x-.5)<1e-6 && Math.abs(uv.getY(i)-y-.5)<1e-6)
  }
})

test('齐平裁剪排除相同厚度、活动、分级、透光、投影不匹配和自定义顶点的构件', () => {
  const base = mesh({x:0,y:0,z:-1,w:6,h:4,d:2})
  const tile = {x:0,y:0,z:-.05,w:3,h:2,d:.1}
  for (const options of [{transparent:true},{userData:{keepFaces:true}},{userData:{noCast:true}}])
    assert.equal(prepareBoxBatches(batchesOf([base,mesh(tile,options)]),cube),0)
  for (const change of [{z:-1,d:2},{z:-.049},{z:-.051,x:2.5}])
    assert.equal(prepareBoxBatches(batchesOf([base,mesh({...tile,...change})]),cube),0)
  const finish = mesh(tile)
  const groups = batchesOf([base,finish])
  assert.equal(prepareBoxBatches(groups,cube,(_,m) => m !== finish.material),0)
  groups.get(finish.material).get(cube)[0].push([])
  assert.equal(prepareBoxBatches(groups,cube),0)
  const custom = new T.BoxGeometry()
  custom.setAttribute('color',custom.attributes.normal.clone())
  assert.equal(prepareBoxBatches(batchesOf([base,finish],custom),custom),0)
})
