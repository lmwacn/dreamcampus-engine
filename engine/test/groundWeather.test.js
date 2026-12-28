import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three'
import { bindSurfaces } from '../src/exterior.js'
import { createGroundReflection, groundMirrorReach, groundPattern, groundSnow, groundWater, lowestVisibleHeight } from '../src/groundWeather.js'

function puddle(small = false) {
  const lens = new T.PerspectiveCamera(60, 16 / 9, .04, 320)
  lens.position.set(0, 1.7, 5)
  lens.lookAt(0, 0, 0)
  const size = new T.Vector2(1920, 1080)
  const clock = { hour: 15, beam: 1, uniforms: { campusWind: { value: 0 } } }
  const pool = createGroundReflection(T, clock, small)
  const state = { changed: false, phase: 1, lamp: 0, instant: false }
  const shots = []
  function capture(draw = (camera, target) => shots.push({ eye: camera.position.clone(), target })) {
    return pool.capture(lens, size, state, draw)
  }
  return { lens, size, clock, pool, state, shots, capture }
}

test('水面位于路面标高，剔除地下物体，停留或轻微转头复用上次取景', () => {
  const { lens, state, pool, capture, shots } = puddle()
  state.level = .35
  const texture = capture()
  const { eye, target } = shots[0]
  assert.ok(eye.distanceTo(new T.Vector3(0, -1, 5)) < 1e-6)
  assert.equal(texture, target.texture)
  assert.equal(texture.colorSpace, T.SRGBColorSpace)
  assert.equal(texture.minFilter, T.LinearMipmapLinearFilter)
  assert.equal(texture.generateMipmaps, true)
  const depth = y => new T.Vector3(0, y, 0).applyMatrix4(pool.projection).z
  assert.ok(depth(.25) < -1 && depth(.45) > -1 && depth(.45) < 1)
  const previous = pool.projection.clone()
  lens.rotateY(.01)
  assert.equal(capture(), texture)
  assert.equal(shots.length, 1)
  assert.deepEqual(pool.projection, previous)
  lens.position.x += .04
  capture()
  assert.equal(shots.length, 1)
  assert.notEqual(pool.uniforms.eyeDelta.value.lengthSq(), 0)
  lens.position.x += .20
  capture()
  assert.equal(pool.uniforms.eyeDelta.value.lengthSq(), 0)
  assert.equal(shots.length, 2)
  state.level = .1
  capture()
  assert.equal(shots.length, 3)
  lens.position.y = .1
  assert.equal(capture(), null)
  lens.position.y = 1.7
  capture()
  assert.equal(shots.length, 4)
  pool.dispose()
})

test('斜裁剪深度能把平移后的视线还原到镜像中的真实物体，贴地时缩短复用距离', () => {
  const { lens, capture, shots, pool } = puddle()
  const { reflectedDepth, depthRow, eyeDelta } = pool.uniforms
  capture()
  const { eye, target } = shots[0]
  assert.equal(reflectedDepth.value, target.depthTexture)
  assert.ok(target.depthTexture.isDepthTexture)
  lens.position.add(new T.Vector3(.11, .02, -.06))
  capture()
  assert.equal(shots.length, 1)
  const now = lens.position.clone()
  now.y *= -1
  const clip = v => new T.Vector4(v.x, v.y, v.z, 1).applyMatrix4(pool.projection)
  const ndc = v => v.clone().divideScalar(v.w)
  for (const point of [new T.Vector3(.6, 0, 1), new T.Vector3(-1, 0, -.3)]) {
    const ray = point.clone().sub(now)
    const q = clip(point)
    const far = q.clone().add(eyeDelta.value)
    for (const factor of [1.1, 3, 11]) {
      const oldPoint = ndc(clip(eye.clone().addScaledVector(ray, factor)))
      const fraction = 1 - far.w * depthRow.value.dot(oldPoint)
      assert.ok(Math.abs(fraction - (1 - 1 / factor)) < 1e-6)
      const uv = ndc(q.clone().addScaledVector(eyeDelta.value, fraction))
      const expected = ndc(clip(now.clone().addScaledVector(ray, factor)))
      assert.ok(Math.hypot(uv.x - expected.x, uv.y - expected.y) < 1e-6)
    }
  }
  pool.invalidate()
  assert.equal(reflectedDepth.value, null)
  lens.position.y = .22
  capture()
  lens.position.x += .04
  capture()
  assert.equal(shots.length, 3)
  assert.ok(groundMirrorReach(1.6, true) < groundMirrorReach(1.6))
  assert.equal(groundMirrorReach(8), .205)
  pool.dispose()
  assert.equal(reflectedDepth.value, null)
})

test('地面视野、反射缓存和视差统一使用相机父节点变换后的世界坐标', () => {
  const { lens, shots, pool, capture } = puddle()
  const rig = new T.Group()
  rig.add(lens)
  rig.position.y = 1.7
  lens.position.y = 0
  rig.rotation.y = Math.PI / 2
  assert.ok(capture())
  assert.ok(shots[0].eye.distanceTo(new T.Vector3(5, -1.7, 0)) < 1e-6)
  rig.position.z += .1
  capture()
  assert.equal(shots.length, 1)
  assert.ok(pool.uniforms.eyeDelta.value.lengthSq() > 0)
  rig.rotation.set(1.4, 0, 0)
  assert.equal(capture(), null)
  assert.equal(pool.uniforms.reflectedDepth.value, null)
  pool.dispose()
})

test('门扇、行人、留影、天气、日照、风动与灯光均可触发积水倒影重拍', () => {
  const { clock, pool, state, shots, capture } = puddle()
  capture()
  clock.uniforms.campusWind.value = .15
  capture()
  assert.equal(shots.length, 1)
  for (const change of [
    () => { clock.uniforms.campusWind.value = .36 },
    () => { clock.hour += .1 },
    () => { clock.beam -= .1 },
    () => { state.lamp = .2 },
    () => { state.phase++ },
    () => { state.changed = true },
    () => { state.instant = true },
    () => { pool.invalidate() },
  ]) {
    const before = shots.length
    change()
    capture()
    assert.equal(shots.length, before + 1)
    state.changed = state.instant = false
    capture()
    assert.equal(shots.length, before + 1)
  }
  state.changed = true
  assert.throws(() => capture(() => {
    assert.equal(pool.uniforms.reflectedDepth.value, null)
    throw Error('采集失败')
  }), /采集失败/)
  assert.equal(pool.uniforms.reflectedDepth.value, null)
  state.changed = false
  const before = shots.length
  capture()
  assert.equal(shots.length, before + 1)
  pool.dispose()
})

test('水面余量也计入分辨率上限，收窄视口后重复利用同一目标', () => {
  for (const small of [false, true]) {
    const { capture, size, pool, shots } = puddle(small)
    const image = capture()
    assert.equal(image.image.width, small ? 653 : 941)
    assert.equal(image.image.height, small ? 367 : 529)
    const target = shots[0].target
    for (const [w, h] of [[2360, 1400], [8192, 4608], [2160, 3840], [1, 1]]) {
      size.set(w, h)
      assert.equal(capture(), image)
      assert.ok(target.width >= 1 && target.height >= 1)
      assert.ok(Math.max(target.width, target.height) <= 960)
      assert.equal(shots.at(-1).target, target)
    }
    let disposed = false
    target.addEventListener('dispose', () => { disposed = true })
    pool.dispose()
    assert.ok(disposed)
  }
})

test('雨雪片段可在局部遮挡分支中合用，不分配采样器或在分支内计算导数', () => {
  assert.ok(groundWater.includes(groundPattern))
  assert.doesNotMatch(groundWater + groundSnow, /\b(?:uniform|sampler\w*|texture\w*|fwidth|dFd[xy])\b/)
  assert.equal((groundWater + groundSnow).match(/float campusGroundHash\(/g).length, 1)
})

test('取景最低点跟随变焦、偏轴和横滚，仰视无地面的画面不触发取景', () => {
  const { lens, capture, shots, pool } = puddle()
  lens.rotation.set(1.1, -.3, 0, 'YXZ')
  assert.equal(capture(), null)
  assert.equal(shots.length, 0)
  lens.setViewOffset(1920, 1080, 40, 210, 1350, 800)
  for (const roll of [-1.2, 0, .48]) {
    lens.rotation.set(-.16, .75, roll, 'YXZ')
    lens.zoom = 1.6
    lens.updateProjectionMatrix()
    lens.updateMatrixWorld()
    let low = Infinity
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      const ray = new T.Vector3(x, y, 0).applyMatrix4(lens.projectionMatrixInverse)
      const point = ray.multiplyScalar(43 / -ray.z).applyMatrix4(lens.matrixWorld)
      low = Math.min(low, point.y)
    }
    assert.ok(Math.abs(low - lowestVisibleHeight(lens, 43)) < 1e-6)
  }
  assert.ok(capture())
  assert.equal(shots.length, 1)
  pool.dispose()
})

test('模板共用地平线与雨钟，铺地和草坪各自留雪，立面不参与水平积水', () => {
  const paving = new T.MeshStandardMaterial(), lawn = new T.MeshLambertMaterial(), facade = new T.MeshPhongMaterial()
  const sky = { horizon: { value: new T.Color() }, campusRainTime: { value: 4 }, campusStorm: { value: .7 } }
  const finish = bindSurfaces({ paving: [paving], lawn: [lawn], facade: [facade] }, sky)
  const compile = (material, type) => {
    const shader = { ...T.ShaderLib[type], uniforms: {} }
    material.onBeforeCompile(shader)
    return shader
  }
  const slab = compile(paving, 'standard'), grass = compile(lawn, 'lambert'), wall = compile(facade, 'phong')
  assert.equal(slab.uniforms.horizon, sky.horizon)
  assert.equal(slab.uniforms.campusRainTime, sky.campusRainTime)
  assert.equal(slab.uniforms.campusStorm, sky.campusStorm)
  assert.match(slab.fragmentShader, /campusRainRing\(campusPoint.xz/)
  for (const surface of [slab, grass]) {
    assert.equal(surface.fragmentShader.match(/float campusGroundHash\(/g).length, 1)
    assert.match(surface.fragmentShader, /campusSnowSurface\(diffuseColor.rgb/)
  }
  assert.doesNotMatch(grass.fragmentShader + wall.fragmentShader, /campusWaterBands|campusRainRing/)
  assert.doesNotMatch(wall.fragmentShader, /campusSnowCover/)
  finish.dispose()
  for (const material of [paving, lawn, facade]) material.dispose()
})

test('流畅档只延长正常眼高、常用焦距下的室外水面复用，贴地和长焦保留精度', () => {
  const normal = groundMirrorReach(1.65)
  const fast = zoom => groundMirrorReach(1.65, false, true, zoom)
  assert.ok(fast(1) > .266 && fast(1) < .275)
  assert.ok(fast(1.4) > normal && fast(1.4) < fast(1))
  assert.equal(fast(1.5), normal)
  assert.equal(groundMirrorReach(.75, false, true), groundMirrorReach(.75))
  assert.equal(groundMirrorReach(1.65, true, true), groundMirrorReach(1.65, true))
})

test('流畅画质降低水面分辨率与静止时的风动刷新频率，拍照仍取当前帧', (t) => {
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  t.after(() => {
    if (oldLocation) Object.defineProperty(globalThis, 'location', oldLocation)
    else delete globalThis.location
  })
  globalThis.location = new URL('https://school.test/?quality=performance')
  for (const small of [false, true]) {
    const { lens, size, capture, shots, pool, state, clock } = puddle(small)
    size.set(3840, 2160)
    assert.equal(capture().image.width, small ? 384 : 560)
    clock.uniforms.campusWind.value = .51
    lens.position.z -= .25
    capture()
    assert.equal(shots.length, 1)
    lens.position.z -= .03
    capture()
    assert.equal(shots.length, 2)
    // 横移时近端角点移出缓存，即使还在 27 厘米内也必须重拍。
    lens.position.x += .25
    capture()
    assert.equal(shots.length, 3)
    state.instant = true
    capture()
    assert.equal(shots.length, 4)
    state.instant = false
    lens.zoom = 2
    lens.updateProjectionMatrix()
    pool.invalidate()
    capture()
    lens.position.z -= .23
    capture()
    assert.equal(shots.length, 6)
    pool.dispose()
  }
})
