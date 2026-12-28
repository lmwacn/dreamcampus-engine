import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { mountOutdoors } from '@dreamcampus/engine/outdoors'
import { aerialNear, createFlightDepth } from '@dreamcampus/engine/depth'

test('普通透视与原镜头一致，航拍提高深度精度，落地恢复，降水与近处角色留出位置', () => {
  const camera = new T.PerspectiveCamera(53,16/9,.075,710)
  const scene = new T.Scene()
  const sky = new T.Mesh(new T.SphereGeometry(500))
  sky.userData.ignoreFlight = true
  scene.add(sky)
  const depth = createFlightDepth(T, scene)
  const original = camera.projectionMatrix.clone()
  camera.position.y = 55
  depth(camera,false)
  assert.equal(camera.near,.075)
  depth(camera,true)
  assert.equal(camera.near,4)
  assert.equal(camera.far,710)
  for (const i of [0,5,8,9]) assert.ok(Math.abs(camera.projectionMatrix.elements[i]-original.elements[i])<1e-10)
  for (const weather of [{rain:.1},{flakes:.03}]) {
    depth(camera,true,weather)
    assert.equal(camera.near,.25)
  }
  depth(camera,true,{},true)
  assert.equal(camera.near,.075)
  depth(camera,true)
  depth(camera,false)
  assert.ok(original.equals(camera.projectionMatrix))
  // 宿主可以在步行期间自行改变近裁面（例如门框前）。
  camera.near = .007
  camera.updateProjectionMatrix()
  depth(camera,false)
  assert.equal(camera.near,.007)
  depth(camera,true)
  depth(camera,false)
  assert.equal(camera.near,.007)
  // 相隔 3 mm 的两个面在 160 米处，原深度不足一档，新的透视有七档以上。
  function steps(near) {
    camera.near = near
    camera.updateProjectionMatrix()
    const z = d => new T.Vector3(0,0,-d).applyMatrix4(camera.projectionMatrix).z
    return (z(160.003)-z(160)) * .5 * (2**24-1)
  }
  assert.ok(steps(.115)<1)
  assert.ok(steps(4)>7)
})

test('屋顶邻域包含父级变换、实例以及不在视点正下方的高墙，变焦及偏轴也按四角查询', () => {
  const scene = new T.Scene(), group = new T.Group()
  const tower = new T.InstancedMesh(new T.BoxGeometry(),new T.MeshLambertMaterial(),2)
  tower.setMatrixAt(0,new T.Matrix4().makeScale(1,50,1).setPosition(50,25,0))
  tower.setMatrixAt(1,new T.Matrix4().makeScale(1,50,1).setPosition(1,25,0))
  tower.count=0 // 首次飞行时高楼暂处于距离裁剪状态
  group.position.x=4
  group.add(tower)
  scene.add(group)
  const camera = new T.PerspectiveCamera(65,16/9,.115,5000)
  const depth = createFlightDepth(T,scene)
  camera.position.set(5,50.2,0)
  depth(camera,true)
  assert.equal(camera.near,.115)
  camera.position.set(0,50.2,0)
  depth(camera,true)
  assert.ok(camera.near >= 1 && camera.near < 4)
  camera.position.set(-20,50.2,0)
  depth(camera,true)
  assert.equal(camera.near,4)
  camera.setViewOffset(1440,810,0,0,720,405)
  let radius
  assert.equal(aerialNear(camera,.115,(x,z,r)=>{ radius=r; return 0 }),4)
  const corner = new T.Vector3(-1,1,-1).applyMatrix4(camera.projectionMatrixInverse)
  assert.ok(radius >= corner.length())
  assert.equal(aerialNear(camera,.115,()=>Infinity),.115)
})

test('合并几何不虚构横跨校园的屋檐，飞行时无需重复遍历建筑', () => {
  const scene = new T.Scene()
  const g = new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute([
    -24,0,0, -24,32,0, -24,32,12, 24,0,0, 24,32,0, 24,32,12,
  ],3))
  const terrain = new T.Mesh(new T.BoxGeometry(20000,2,20000))
  scene.add(new T.Mesh(g),terrain)
  const camera = new T.PerspectiveCamera(70,16/9,.1,1500)
  const depth = createFlightDepth(T,scene)
  scene.traverse = () => assert.fail('不应在飞行时重新遍历')
  for (const [x,y,near] of [[0,32,4],[-24,32,.1],[24,32,.1],[0,1.5,.1]]) {
    camera.position.set(x,y,2)
    depth(camera,true)
    assert.equal(camera.near,near)
  }
})

test('庭院先种树再记录净空，移动到树冠时恢复近裁面，离开后能再升档', () => {
  const doc = new EventTarget()
  doc.defaultView = {
    location: { search: '' }, matchMedia: () => new EventTarget(), Option: class {},
  }
  const panel = {
    ownerDocument: doc,
    querySelector: () => Object.assign(new EventTarget(), { setAttribute() {}, replaceChildren() {}, add() {} }),
  }
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(55,16/9,.07,550)
  const texture = new T.DataTexture(new Uint8Array(32 * 16 * 4).fill(200),32,16)
  const outdoors = mountOutdoors(T,scene,{
    school: { latitude:35, north:0, hour:9, season:'summer', condition:'sunny' },
    texture, panel, site: { trees:[[20,0,-10,12,3]] }, invalidate() {},
  })
  try {
    for (const [i,x] of [0,20,0].entries()) {
      camera.position.set(x,12,-10)
      outdoors.prepare(camera,i*100,true,true)
      assert.equal(camera.near,x === 20 ? .07 : 4)
    }
    outdoors.prepare(camera,300,true,false)
    assert.equal(camera.near,.07)
  } finally {
    outdoors.dispose()
    texture.dispose()
  }
  assert.equal(scene.children.length,0)
})

test('跟拍支架和场景根节点使用同一套世界坐标，四个偏轴近角都不会被漏查', () => {
  const scene = new T.Group(), root = new T.Group(), rig = new T.Group()
  const roof = new T.Mesh(new T.BoxGeometry(12,40,12))
  roof.position.y = 20
  scene.add(roof)
  root.position.x = 100
  root.add(scene)
  rig.position.x = 100
  const camera = new T.PerspectiveCamera(55,16/9,.115,2000)
  rig.add(camera)
  const depth = createFlightDepth(T,scene)
  camera.position.y = 40.19
  depth(camera,true)
  assert.equal(camera.near,.115)
  rig.position.x = 0
  depth(camera,true)
  assert.equal(camera.near,4)
  camera.setViewOffset(1440,810,300,230,800,405)
  camera.rotation.z = .32
  rig.scale.set(1.2,1.5,1.1)
  rig.rotation.y = .59
  let radius
  assert.equal(aerialNear(camera,.115,(x,z,r)=>{ radius=r; return 0 }),4)
  const center = new T.Vector3().setFromMatrixPosition(camera.matrixWorld)
  const corners = [-1,1].flatMap(x => [-1,1].map(y =>
    new T.Vector3(x,y,-1).unproject(camera).distanceTo(center)))
  assert.ok(Math.abs(radius - .45 - Math.max(...corners)) < 1e-8)
  assert.throws(() => aerialNear(new T.OrthographicCamera(),.1,()=>0),/透视/)
})
