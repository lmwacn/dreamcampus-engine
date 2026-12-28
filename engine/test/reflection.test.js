import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import {
  createPlanarMirror, createReflectionBudget, createReflectionClip, createReflectionCoverage,
  createReflectionLevels, createReflectionSchedule,
} from '../src/glazing.js'
import { createBatchPass } from '../src/rendering.js'

test('窄画幅俯视水面时同时验证近端、无穷远和偏轴角点', () => {
  const camera = new T.PerspectiveCamera(48, .8, .05, 450)
  const rig = new T.Group()
  rig.position.set(11, 1.65, -8)
  rig.rotation.y = .75
  rig.add(camera)
  camera.rotation.set(-Math.PI / 2, 0, .13)
  camera.setViewOffset(800, 1000, 19, 11, 762, 987)
  const image = createPlanarMirror(T, new T.WebGLRenderTarget(1, 1))
  let draws = 0
  const capture = () => {
    assert.ok(image.capture(camera, {
      axis: 'y', side: 1, position: 0, width: 400, height: 500, margin: 1.12, reach: .205,
    }, () => { draws++ }))
    return draws
  }
  assert.equal(capture(), 1)
  assert.equal(capture(), 1)
  camera.position.x = .01
  assert.equal(capture(), 1)
  // 只比较远处的射线方向会错过这次纯平移。近处水面已移出旧图。
  camera.position.x = .14
  assert.equal(capture(), 2)
  camera.rotation.x += .25
  assert.equal(capture(), 3)
  const check = createReflectionCoverage(T)
  rig.position.y = 0
  assert.equal(check(camera, image.camera, new T.Vector3(0, 1, 0), new T.Vector3()), false)
  image.dispose()
})

test('水面和窗面将可预料的碰撞错开，不延迟已失效的镜像或放大大步移动的负担', () => {
  const budget = createReflectionBudget()
  const lens = new T.PerspectiveCamera(), eye = new T.Vector3()
  const start = (x) => { lens.position.x = x; budget.begin(lens) }
  start(.13)
  start(.17)
  assert.equal(budget.motion(eye, .2), false)
  assert.equal(budget.motion(eye, .2), true)
  assert.equal(budget.motion(eye, .2), false)
  assert.equal(budget.claim(false, true), false)
  assert.equal(budget.claim(true), true)
  assert.equal(budget.claim(true), true)
  for (const x of [.17, .13, -.5, .03, .13]) {
    start(x)
    assert.equal(budget.motion(eye, .2), false)
    assert.equal(budget.motion(eye, .2), false)
  }
  budget.begin()
  assert.equal(budget.claim(false), false)
  assert.equal(budget.claim(false, true), true)
})

test('镜面共用帧预算，重采失败不复用旧图，镜头子样本和下一次快门分开处理', () => {
  const a = createReflectionSchedule(), b = createReflectionSchedule()
  const budget = createReflectionBudget()
  const frame = (now, flags) => { budget.begin(); return { now, budget, light: 1, ...flags } }
  function render(mirror, f, moving = false) {
    const needed = mirror.claim(f, false, moving, 40, 350)
    if (needed) mirror.commit(f)
    return needed
  }
  const first = frame(0)
  assert.deepEqual([render(a, first), render(b, first)], [true, true])
  const walk = frame(50)
  assert.deepEqual([render(a, walk, true), render(b, walk, true)], [true, false])
  const late = frame(85)
  budget.claim(true)
  assert.equal(render(b, late, true), true)
  const stop = frame(87, { still: true })
  assert.equal(render(a, stop, true), true)
  assert.equal(render(b, stop, true), true)
  assert.equal(render(a, frame(88)), false)
  assert.equal(a.claim(frame(89), true, false, 40), true)
  assert.equal(render(a, frame(90)), true)
  assert.equal(render(a, frame(91, { light: 2 })), true)
  for (const count of [5, 9]) {
    const photo = frame(100, { photo: true })
    assert.equal(render(a, photo), true)
    a.clear(photo)
    for (let i = 1; i < count; i++) assert.equal(a.claim(photo, true, true, 40), false)
  }
  assert.equal(render(a, frame(101)), true)
  assert.equal(render(a, frame(102)), false)
  a.clear()
  assert.equal(render(a, frame(103)), true)
})

function box(x, y, z, size = .1) {
  return new T.Box3().setFromCenterAndSize(new T.Vector3(x, y, z), new T.Vector3(size, size, size))
}

test('水膜范围仅剔除沿整条视线均够不到水面的物体，保留越过视线的树冠', () => {
  const clip = createReflectionClip()
  const test = clip.water(new T.Vector3(0, -1.7, 0), 0, 24, .022)
  assert.equal(test(box(15, 0, 0)), true)
  assert.equal(test(box(42, 0, 42)), false)
  assert.equal(test(box(42, 1, 42, 3)), true)
  assert.equal(test(box(0, -3, 0)), false)
  assert.equal(clip.water(new T.Vector3(0, -.2, 0), 0, 24, .025), undefined)
  assert.throws(() => clip.water(new T.Vector3(), 0, 0, 0), RangeError)
})

test('窗锥适配两个轴和内外两侧，跨越边界和镜眼的包围盒不能提前消失', () => {
  const clip = createReflectionClip()
  for (const axis of ['x', 'z']) for (const sign of [-1, 1]) {
    const pt = (d, u, y = 1) => axis === 'x' ? [d * sign, y, u] : [u, y, d * sign]
    const check = clip.pane(new T.Vector3(...pt(-5, 0)), { axis, pos: 0, box: box(...pt(0, 0), 2) }, .02)
    assert.equal(check(box(...pt(4, 0))), true)
    assert.equal(check(box(...pt(8, 3))), true)
    assert.equal(check(box(...pt(4, 4))), false)
    assert.equal(check(box(...pt(4, 3), 2)), true)
    assert.equal(check(box(...pt(4, 0, 6))), false)
    assert.equal(check(box(...pt(-7, 0))), false)
    assert.equal(check(box(...pt(-5, 0))), true)
  }
  assert.equal(clip.pane(new T.Vector3(), { axis: 'x', pos: .25 }, .05), undefined)
})

test('反射裁剪支持没有细节分级的批次，异常和阴影更新不会污染主画面', () => {
  const camera = new T.PerspectiveCamera(60, 1, .05, 40)
  const batches = [-1, 0, 1].map(x => ({ obj: new T.Mesh(), bounds: box(x, 0, -4) }))
  const pass = createBatchPass(T, batches, () => null)
  const state = () => batches.map(row => row.obj.visible)
  const renderer = {
    shadowMap: {},
    render() { assert.deepEqual(state(), [false, true, true]); throw new Error('断开') },
  }
  assert.throws(() => pass(renderer, {}, camera, 1, b => b.max.x > 0), /断开/)
  assert.deepEqual(state(), [true, true, true])
  renderer.shadowMap.needsUpdate = true
  renderer.render = () => assert.deepEqual(state(), [true, true, true])
  pass(renderer, {}, camera, 1, () => false)
})

test('镜像按像素临时换档，不改主眼滞回、不侵入近处树冠，异常时完整还原', () => {
  const draw = createReflectionLevels()
  const primary = new T.PerspectiveCamera(), mirror = primary.clone()
  const group = new T.LOD()
  const full = new T.Mesh(new T.SphereGeometry(5)), coarse = new T.Mesh()
  full.geometry.computeBoundingSphere()
  group.addLevel(full, 0)
  group.addLevel(coarse, 25, .1)
  group.autoUpdate = false
  const visible = () => [full.visible, coarse.visible, group.getCurrentLevel()]
  const renderer = { domElement: { height: 1000 }, getRenderTarget: () => ({ height: 300 }) }
  for (const distance of [10, 18]) {
    group.position.z = -distance
    group.updateMatrixWorld()
    group.update(primary)
    renderer.render = () => {
      assert.deepEqual(visible(), distance === 10 ? [true, false, 0] : [false, true, 0])
      throw new Error('中断')
    }
    assert.throws(() => draw(renderer, {}, mirror, primary, [group]), /中断/)
    assert.deepEqual(visible(), [true, false, 0])
    assert.equal(group.autoUpdate, false)
  }
  full.visible = false
  renderer.render = () => assert.deepEqual(visible(), [false, false, 0])
  draw(renderer, {}, mirror, primary, [group])
})

test('长车列按整组实例半径保留近端细节，观察者走远才能切换', () => {
  const draw = createReflectionLevels()
  const eye = new T.PerspectiveCamera()
  const wheels = new T.InstancedMesh(new T.SphereGeometry(.3), new T.MeshBasicMaterial(), 2)
  wheels.setMatrixAt(0, new T.Matrix4().makeTranslation(0, 0, -10))
  wheels.setMatrixAt(1, new T.Matrix4().makeTranslation(0, 0, 10))
  const group = new T.LOD().addLevel(wheels, 0).addLevel(new T.Mesh(), 24)
  const renderer = {
    domElement: { height: 900 },
    getRenderTarget: () => ({ height: 210 }),
    render: () => wheels.visible,
  }
  for (const distance of [12, 19]) {
    group.position.z = -distance
    group.updateMatrixWorld()
    group.update(eye)
    assert.equal(draw(renderer, {}, eye.clone(), eye, [group]), distance === 12)
    assert.equal(wheels.visible, true)
  }
})
