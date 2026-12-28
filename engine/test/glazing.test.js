import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { bindSurfaces } from '../src/exterior.js'
import { chooseFacades, collectFacades, createFacadeMirror, createPlanarMirror, facadeUniforms } from '../src/glazing.js'

function lens() {
  const camera = new T.PerspectiveCamera(60, 1.6, .07, 400)
  camera.position.set(0, 1.7, 5)
  camera.updateMatrixWorld()
  return camera
}

function windows(box = false) {
  const scene = new T.Scene(), mat = new T.MeshLambertMaterial({ transparent: true })
  const panes = new T.InstancedMesh(box ? new T.BoxGeometry() : new T.PlaneGeometry(), mat, 4)
  for (const [i, x, z, angle] of [[0, -1.2, 0, 0], [1, 1.2, .009, 0], [2, -1, -2.4, 0], [3, 0, 1, Math.PI]]) {
    const m = new T.Matrix4().makeRotationY(angle).scale(new T.Vector3(2, 2, .034))
    panes.setMatrixAt(i, m.setPosition(x, 1.7, z))
  }
  scene.add(panes)
  return { scene, mat }
}

function rendererMock() {
  return {
    domElement: { width: 1920, height: 1080 },
    shadowMap: { needsUpdate: true, autoUpdate: true },
    target: null,
    setRenderTarget(target) { this.target = target },
    getRenderTarget() { return this.target },
  }
}

test('偏轴镜头的窗面投影横向翻转，保留窗前景物，斜裁掉玻璃后的室内', () => {
  const camera = lens(), target = new T.WebGLRenderTarget(1, 1)
  camera.setViewOffset(1800, 900, 130, 50, 1200, 780)
  const mirror = createPlanarMirror(T, target)
  const options = { axis: 'z', side: 1, position: 0, cut: .12, width: 400, height: 250, margin: 1.2 }
  let draws = 0
  function draw(reflected, output) {
    draws++
    assert.equal(output, target)
    assert.deepEqual([output.width, output.height], [480, 300])
    assert.deepEqual(reflected.position.toArray(), [0, 1.7, -5])
    const p = new T.Vector3(0, 1.7, .12)
    assert.ok(Math.abs(p.clone().project(reflected).z + 1) < 1e-6)
    assert.ok(p.clone().setZ(1).project(reflected).z > -1)
    assert.ok(p.clone().setZ(-1).project(reflected).z < -1)
    const uv = p.clone().project(camera)
    const flipped = p.clone().project(reflected)
    assert.ok(Math.abs(uv.x + flipped.x * options.margin) < 1e-6)
    assert.ok(Math.abs(uv.y - flipped.y * options.margin) < 1e-6)
    assert.ok(p.clone().project(reflected).unproject(reflected).distanceTo(p) < 1e-6)
  }
  assert.equal(mirror.capture(camera, options, draw), target.texture)
  assert.equal(mirror.capture(camera, options, draw), target.texture)
  assert.equal(draws, 1)
  mirror.dispose()
})

test('只有视角、位置和灯光都允许才复用，变焦、转身、尺寸变化或失败后重拍', () => {
  const camera = lens(), mirror = createPlanarMirror(T, new T.WebGLRenderTarget(1, 1))
  const options = { axis: 'z', side: 1, position: 0, width: 300, height: 210, state: 1 }
  let draws = 0
  const shoot = () => mirror.capture(camera, options, () => { draws++ })
  shoot()
  camera.rotateY(.01)
  camera.position.x += .01
  shoot()
  assert.equal(draws, 1)
  assert.equal(mirror.eye.x, 0)
  camera.position.x += .1
  shoot()
  camera.rotateY(.29)
  shoot()
  camera.zoom = .62
  camera.updateProjectionMatrix()
  shoot()
  assert.equal(draws, 4)
  options.state++
  shoot()
  options.width++
  shoot()
  options.cut = .02
  shoot()
  assert.equal(draws, 7)
  mirror.invalidate()
  assert.throws(() => mirror.capture(camera, options, () => { throw new Error('中止绘制') }), /中止绘制/)
  shoot()
  assert.equal(draws, 8)
  assert.throws(() => mirror.capture(camera, { ...options, width: 0 }, () => {}), RangeError)
  mirror.dispose()
})

test('增大边界预留可提前补拍，镜头静止仍复用，移出视角时立即更新', () => {
  const camera = lens(), mirror = createPlanarMirror(T, new T.WebGLRenderTarget(1, 1))
  let draws = 0
  const shot = reserve => mirror.capture(camera, {
    axis: 'z', side: 1, position: 0, margin: 1.36, width: 492, height: 311, reserve,
  }, () => { draws++ })
  shot()
  shot(.12)
  camera.rotateY(.1)
  shot()
  assert.equal(draws, 1)
  shot(.12)
  assert.equal(draws, 2)
  camera.rotateY(.3)
  shot()
  assert.equal(draws, 3)
  mirror.dispose()
})

test('同向相邻外窗共享平面，正反面分开，窄预算只保留一面，背离与远距离不取景', () => {
  const { scene } = windows(), camera = lens()
  const groups = collectFacades(T, scene, () => true)
  assert.equal(groups.length, 3)
  assert.equal(groups[0].parts.reduce((sum, part) => sum + part.area, 0), 8)
  const frustum = new T.Frustum()
  function choose(small = false) {
    camera.updateMatrixWorld()
    frustum.setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    return chooseFacades(T, groups, camera.position, frustum, false, small, 36, true)
  }
  assert.deepEqual(choose(), [groups[0], groups[1]])
  assert.deepEqual(choose(true), [groups[0], undefined])
  assert.equal(groups[1].weight, 0)
  camera.position.z = 120
  assert.equal(choose()[0], undefined)
  camera.position.z = 5
  camera.rotateY(Math.PI)
  assert.equal(choose()[0], undefined)
})

test('原地转头时按实际窗格复用，视野带入旧图之外的窗扇才补拍，跟拍支架采用世界坐标', () => {
  const camera = lens(), rig = new T.Group(), scene = new T.Scene()
  rig.add(camera)
  rig.position.x = 2
  const panes = new T.InstancedMesh(new T.PlaneGeometry(), new T.MeshLambertMaterial(), 2)
  panes.setMatrixAt(0, new T.Matrix4().makeTranslation(2, 1.7, 0))
  panes.setMatrixAt(1, new T.Matrix4().makeTranslation(10, 1.7, 0))
  scene.add(panes)
  const renderer = rendererMock(), uniforms = facadeUniforms(T)
  let draws = 0
  renderer.render = (s, mirror) => {
    draws++
    assert.deepEqual(mirror.position.toArray(), [rig.position.x, 1.7, -5])
  }
  const facade = createFacadeMirror(T, renderer, { uniforms, eligible: () => true })
  const capture = () => facade.capture(scene, camera, 960, 540, 0)
  capture()
  camera.rotateY(-.14)
  capture()
  assert.equal(draws, 1)
  camera.rotateY(-.25)
  capture()
  assert.equal(draws, 2)
  rig.position.x += .3
  capture()
  assert.equal(draws, 3)
  facade.dispose()
})

test('立面上限含取景余量，采集解绑当前纹理，禁止递归，异常时恢复阴影与目标', () => {
  const { scene } = windows(), camera = lens()
  const renderer = rendererMock(), uniforms = facadeUniforms(T)
  for (const maxScale of [0, -1, 1.1, NaN])
    assert.throws(() => createFacadeMirror(T, renderer, { uniforms, maxScale }), RangeError)
  const capture = () => facade.capture(scene, camera, 1920, 1080, 1)
  let fail = false, draws = 0, released = false
  const facade = createFacadeMirror(T, renderer, {
    uniforms,
    eligible: () => true,
    draw() {
      draws++
      assert.ok(renderer.target.width <= 512 && renderer.target.height <= 512)
      assert.equal(renderer.shadowMap.needsUpdate || renderer.shadowMap.autoUpdate, false)
      assert.equal(uniforms.campusFacadeMap.value, null)
      assert.equal(uniforms.campusFacadePlane.value.w, 0)
      capture()
      renderer.target.addEventListener('dispose', () => { released = true })
      if (fail) throw new Error('中止绘制')
    },
  })
  capture()
  facade.clear()
  assert.equal(uniforms.campusFacadeMap.value, null)
  capture()
  assert.ok(uniforms.campusFacadeMap.value?.isTexture)
  assert.equal(draws, 1)
  facade.reset()
  fail = true
  assert.throws(capture, /中止绘制/)
  assert.equal(renderer.target, null)
  assert.deepEqual(renderer.shadowMap, { needsUpdate: true, autoUpdate: true })
  assert.equal(uniforms.campusFacadeMap.value, null)
  fail = false
  capture()
  assert.equal(draws, 3)
  assert.equal(released, false)
  facade.dispose()
  assert.equal(released, true)
  assert.equal(uniforms.campusFacadeMap.value, null)
})

test('学校模板低档不建镜像，精细档薄盒背面可采集，换季、雨后与时间变化更新', () => {
  const { scene, mat } = windows(true), camera = lens()
  camera.position.z = -8
  camera.rotateY(Math.PI)
  const renderer = rendererMock(), clock = { hour: 9 }
  const climate = { cloud: 0, rainCloud: 0, wet: 0, snow: 0, rain: 0, flakes: 0, grass: 0 }
  const sky = { campusRainTime: { value: 0 }, campusStorm: { value: 0 } }
  let draws = 0
  renderer.render = () => { draws++ }
  for (const liveGlass of [false, true]) {
    const finish = bindSurfaces({ glass: [mat] }, sky, { T, clock, liveGlass })
    const shader = { uniforms: {}, fragmentShader: '#include <opaque_fragment>' }
    mat.onBeforeCompile(shader)
    assert.match(shader.fragmentShader, /campusGlassOpacity/)
    assert.equal(shader.fragmentShader.includes('campusFacadeMap'), liveGlass)
    const sample = () => finish.capture(renderer, scene, camera, climate)
    sample()
    sample()
    assert.equal(draws, liveGlass ? 1 : 0)
    if (liveGlass) {
      assert.equal(shader.uniforms.campusFacadePlane.value.y, -1)
      climate.wet = 1
      sample()
      climate.grass = -.45
      sample()
      clock.hour += .2
      sample()
      assert.equal(draws, 4)
    }
    finish.dispose()
  }
})
