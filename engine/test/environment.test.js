import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three'
import { createEnvironment, reflectionPhase, seasons, weatherNames, snowOnTop } from '../src/environment.js'
import { createSkyClock } from '../src/sky.js'

test('反射随雨云、降水、积水和融雪分档，首层薄水和干透各自换帧', () => {
  const base = { cloud: 0, rainCloud: 0, rain: 0, wet: 0, snow: 0, flakes: 0 }
  const phases = new Set([reflectionPhase(base)])
  for (const key of Object.keys(base)) {
    const at = amount => reflectionPhase({ ...base, [key]: amount })
    assert.equal(at(.001), at(.002))
    for (const amount of [.001, .5, .999, 1]) phases.add(at(amount))
  }
  assert.equal(phases.size, 1 + Object.keys(base).length * 4)
  for (const wet of [undefined, NaN, -1, 1.1]) {
    assert.throws(() => reflectionPhase({ ...base, wet }), /wet/)
  }
})

test('季节改变树色和落叶量，反复切换不累积染色、移动纸屑或改写落点', () => {
  const scene = new T.Scene()
  const mat = new T.MeshLambertMaterial({ color: 0x597833 })
  const base = mat.color.clone()
  const sites = Object.freeze(Array.from({ length: 100 }, (_, i) => [i, 0, 0]))
  const env = createEnvironment(T, scene, { foliage: [mat], leaves: sites, litter: [[2, 1, 3]] })
  const leaves = scene.getObjectByName('leaves').geometry
  const paper = scene.getObjectByName('paper').geometry.attributes.position
  const original = paper.array.slice()
  const colors = new Set()
  const amounts = {}
  for (const season of Object.keys(seasons)) {
    for (const weather of Object.keys(weatherNames)) {
      env.set(season, weather)
      colors.add(mat.color.getHex())
      amounts[season] = leaves.drawRange.count
      assert.deepEqual(paper.array, original)
    }
  }
  assert.equal(colors.size, 4)
  assert.ok(amounts.autumn > amounts.winter && amounts.winter > amounts.summer)
  assert.throws(() => env.set('spring', 'unknown'), RangeError)
  env.set('summer', 'sunny')
  assert.deepEqual(mat.color, base)
  env.set('winter', 'snow')
  env.dispose()
  assert.deepEqual(mat.color, base)
  assert.equal(scene.children.length, 0)
})

test('雨雪跟随视点，裁切屋顶以下粒子，室内和雨后停用，重复切换复用缓冲', () => {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  camera.position.set(200, 3, -200)
  const heightAt = (x) => (x > 200 ? 15 : 2)
  const env = createEnvironment(T, scene, { heightAt })
  assert.equal(env.update(camera, 0.1), false)
  for (const weather of ['rain', 'snow', 'rain']) {
    env.set('winter', weather)
    const effect = scene.getObjectByName(weather)
    assert.equal(env.update(camera, 0.1), true)
    const {
      attributes: { position },
      drawRange,
    } = effect.geometry
    assert.ok(drawRange.count > 100)
    for (let i = 0; i < drawRange.count; i += weather === 'rain' ? 2 : 1) {
      assert.ok(position.getX(i) <= 200 && position.getX(i) >= 185)
      assert.ok(position.getY(i) >= 2)
    }
    const previous = position.array.slice()
    env.update(camera, 0.1)
    assert.notDeepEqual(position.array, previous)
    assert.equal(env.update(camera, 0.1, true), false)
    assert.equal(effect.visible, false)
    env.update(camera, 0.1)
    env.set('winter', 'after')
    assert.equal(effect.visible, false)
    assert.equal(env.update(camera, 0.1), false)
  }
  assert.equal(scene.children[0].children.length, 2)
  env.dispose()
})

test('春转冬先变黄再落叶，回春抽芽，中途切天气不重置生长进度', () => {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const mat = new T.MeshLambertMaterial({ alphaTest: 0.31 })
  const env = createEnvironment(T, scene, {
    deciduous: [mat],
    crowns: [
      [2, 0, 0, 8, 3, [[3, 6, 1]]],
      [150, 0, 0, 5, 2],
    ],
  })
  env.set('spring', 'sunny')
  const spring = mat.color.clone()
  env.transition('winter', 'sunny')
  assert.equal(env.update(camera, 3.1), true)
  assert.ok(mat.color.r > spring.r && mat.color.g < spring.g)
  const leaves = scene.getObjectByName('seasonal-leaves')
  assert.ok(leaves.visible && leaves.count > 0 && leaves.count <= 76)
  env.update(camera, 1)
  const height = leaves.instanceMatrix.array[13]
  env.update(camera, 0.1)
  assert.ok(leaves.instanceMatrix.array[13] < height)
  assert.equal(env.update(camera, 4), false)
  assert.ok(!mat.visible && !leaves.visible)
  env.transition('spring', 'sunny')
  env.update(camera, 3.1)
  assert.ok(mat.visible && mat.opacity < 1)
  const matrix = new T.Matrix4()
  leaves.getMatrixAt(0, matrix)
  const stem = new T.Vector3(0, 0, -0.08).applyMatrix4(matrix)
  assert.ok(stem.distanceTo(new T.Vector3(3, 6, 1)) < 0.00001)
  const opening = mat.opacity
  env.transition('spring', 'rain')
  env.update(camera, 0.6)
  assert.ok(mat.opacity > opening && mat.opacity < 1 && leaves.count > 0)
  env.update(camera, 4.6)
  assert.equal(env.transitioning, false)
  assert.deepEqual(mat.color, spring)
  assert.equal(mat.alphaTest, 0.31)
  env.transition('winter', 'snow')
  env.update(camera, 2)
  const before = mat.color.clone()
  env.transition('summer', 'cloudy')
  env.update(camera, 0)
  assert.deepEqual(mat.color, before)
  env.set('winter', 'snow')
  assert.ok(!leaves.visible && !mat.visible && !env.transitioning)
  env.dispose()
  assert.equal(mat.opacity, 1)
  assert.equal(mat.visible, true)
})

test('雨丝有方向和透明度渐变，落地水珠只在近处弹起', () => {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  camera.position.y = 1.65
  const env = createEnvironment(T, scene)
  env.set('summer', 'rain')
  env.update(camera, 0.1)
  const {
    attributes: { position, color },
    drawRange,
  } = scene.getObjectByName('rain').geometry
  let splashes = 0,
    streaks = 0
  for (let i = 0; i < drawRange.count; i += 2) {
    assert.ok(color.getW(i) > color.getW(i + 1))
    if (position.getY(i + 1) - position.getY(i) < 0.02) {
      splashes++
      assert.ok(position.getY(i) < 0.04)
    } else {
      streaks++
      assert.ok(position.getX(i + 1) < position.getX(i))
    }
  }
  assert.ok(splashes > 0 && streaks > splashes)
  env.dispose()
})

test('阵雨先压暗云底再落雨，收雨或切回另一校区不会沿用错误的云色', () => {
  const skyClock = createSkyClock()
  const camera = new T.PerspectiveCamera()
  const first = createEnvironment(T, new T.Scene(), { skyClock })
  const second = createEnvironment(T, new T.Scene(), { skyClock })
  const bank = skyClock.uniforms.campusRainCloud
  first.transition('summer', 'rain')
  first.update(camera, 0.5)
  const darkening = bank.value
  assert.ok(darkening > 0 && darkening < 1)
  assert.equal(first.climate.rain, 0)
  first.transition('summer', 'cloudy')
  first.update(camera, 0)
  assert.equal(bank.value, darkening)
  first.update(camera, 5)
  assert.equal(bank.value, 0)
  first.set('summer', 'rain')
  first.update(camera, 0)
  assert.equal(bank.value, 1)
  second.update(camera, 0)
  assert.equal(bank.value, 0)
  first.transition('winter', 'snow')
  first.update(camera, 2.4)
  assert.equal(first.climate.rain, 0)
  assert.ok(bank.value > 0 && bank.value < 1)
  first.update(camera, 2.6)
  assert.equal(bank.value, 0)
  first.dispose()
  second.dispose()
})

test('云、雪花、积雪分阶段出现，天气和季节可独立打断并从当前画面继续', () => {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const env = createEnvironment(T, scene)
  const c = env.climate
  env.transition('winter', 'snow')
  assert.ok(env.changingWeather && env.transitioning)
  env.update(camera, 0.6)
  assert.ok(c.cloud > 0 && c.flakes === 0 && c.snow === 0)
  env.update(camera, 0.8)
  assert.ok(c.flakes > 0 && c.snow === 0)
  env.update(camera, 1.6)
  assert.ok(c.snow > 0 && c.snow < c.flakes)
  const mid = { ...c }
  env.transition('winter', 'rain')
  env.update(camera, 0)
  assert.deepEqual(c, mid)
  env.update(camera, 1.4)
  assert.ok(c.rain > 0 && c.flakes > 0 && c.snow < mid.snow)
  env.transition('spring', 'rain')
  env.update(camera, 3.7)
  assert.ok(!env.changingWeather && env.transitioning)
  const { grass, ...climate } = c
  assert.ok(grass > -1 && grass < 0.35)
  assert.deepEqual(climate, { rain: 1, flakes: 0, snow: 0, wet: 1, cloud: 1, rainCloud: 1 })
  env.transition('spring', 'sunny')
  env.update(camera, 2.5)
  assert.ok(c.rain === 0 && c.wet > 0)
  env.set('winter', 'damp')
  assert.equal(c.wet, 0.5)
  assert.ok(!env.changingWeather && !env.transitioning)
  env.dispose()
})

test('融雪留下薄水膜，雨雪交替、打断和减少动态效果都不会残留虚假积水', () => {
  const env = createEnvironment(T, new T.Scene())
  const eye = new T.PerspectiveCamera()
  const c = env.climate
  env.set('winter', 'snow')
  env.transition('spring', 'sunny')
  env.update(eye, 0.4)
  assert.equal(c.wet, 0)
  env.update(eye, 2.9)
  assert.ok(c.snow < 0.15 && c.wet > 0.35 && c.wet < 0.5 && c.rain === 0)
  env.update(eye, 0.7)
  assert.equal(c.snow, 0)
  assert.ok(c.wet > 0.2 && c.wet < 0.4)
  const mid = { ...c }
  env.transition('spring', 'rain')
  env.update(eye, 0)
  assert.deepEqual(c, mid)
  env.update(eye, 5)
  assert.equal(c.wet, 1)
  env.set('winter', 'snow')
  env.transition('winter', 'cloudy')
  env.update(eye, 5)
  assert.equal(c.wet, 0)
  env.set('winter', 'snow')
  env.set('winter', 'sunny')
  assert.equal(c.wet, 0)
  assert.equal(c.snow, 0)
  env.dispose()
})

test('雨雪随夜色变暗，只在靠近灯下的光束内染暖', () => {
  const clock = createSkyClock({ hour: 2 })
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera()
  camera.position.y = 1.65
  assert.throws(() => createEnvironment(T, scene, { lamps: [[1, 2, -5, 3]] }))
  const env = createEnvironment(T, scene, {
    skyClock: clock,
    lamps: [
      [0, 0, 6, 6],
      [100, 0, 4, 6],
    ],
  })
  for (const kind of ['rain', 'snow']) {
    clock.set(2)
    env.set('winter', kind)
    env.update(camera, 0.1)
    const {
      drawRange,
      attributes: { position, color },
    } = scene.getObjectByName(kind).geometry
    let near = 0,
      dark = 0
    for (let i = 0; i < drawRange.count; i += kind === 'rain' ? 2 : 1) {
      const d = Math.hypot(position.getX(i), position.getZ(i))
      if (d > 6 || position.getY(i) > 6.5) {
        assert.ok(color.getX(i) < 0.08 && color.getZ(i) > color.getX(i))
        dark++
      } else if (color.getX(i) > 0.4) near++
    }
    assert.ok(near > 0 && dark > near)
    clock.set(12)
    env.update(camera, 0)
    assert.equal(color.getX(0), 1)
    assert.equal(color.getZ(0), 1)
  }
  env.dispose()
})

test('季节草色可中断，纸屑遇水变暗，雪退后仍留在原位', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera()
  const env = createEnvironment(T, scene, {
    litter: [[2, 0, 1]],
    leaves: [
      [0, 0, 0],
      [1, 0, 1],
    ],
  })
  const paper = scene.getObjectByName('paper')
  env.set('winter', 'snow')
  assert.equal(paper.geometry.drawRange.count, 0)
  assert.equal(env.climate.grass, -1)
  env.transition('spring', 'rain')
  env.update(camera, 5)
  const mid = env.climate.grass
  assert.ok(mid > -1 && mid < 0.35)
  assert.ok(paper.material.color.r < 0.8 && paper.geometry.drawRange.count === paper.geometry.index.count)
  env.transition('autumn', 'after')
  env.update(camera, 0)
  assert.equal(env.climate.grass, mid)
  env.update(camera, 8)
  assert.equal(env.climate.grass, -0.45)
  env.set('summer', 'sunny')
  assert.equal(paper.material.color.r, 1)
  assert.equal(env.climate.grass, 0)
  env.dispose()
})

test('积雪材质按世界法线选择朝上表面，保留原法线贴图', () => {
  const amount = { value: 0.35 }
  for (const type of ['lambert', 'phong', 'standard']) {
    const shader = { ...T.ShaderLib[type], uniforms: {} }
    snowOnTop(shader, amount, 0.78)
    assert.equal(shader.uniforms.campusFrost, amount)
    assert.equal(shader.uniforms.campusHold.value, 0.78)
    assert.match(shader.fragmentShader, /campusSlope>.23/)
    assert.match(shader.fragmentShader, /#include <normal_fragment_maps>/)
    assert.throws(() => snowOnTop(shader, amount))
  }
  assert.throws(() => snowOnTop({ ...T.ShaderLib.basic, uniforms: {} }, amount))
})

test('落叶树阴影和叶片使用同一覆盖进度，保留自定义阴影和常绿树', () => {
  const scene = new T.Scene()
  const mat = new T.MeshLambertMaterial({ alphaTest: 0.3 })
  const tree = new T.Mesh(new T.PlaneGeometry(), mat)
  tree.castShadow = true
  const other = tree.clone()
  const special = new T.MeshDepthMaterial()
  other.customDepthMaterial = special
  scene.add(tree, other)
  const env = createEnvironment(T, scene, { deciduous: [mat] })
  const depth = { ...T.ShaderLib.depth, uniforms: {} }
  tree.customDepthMaterial.onBeforeCompile(depth)
  const color = { ...T.ShaderLib.lambert, uniforms: {} }
  mat.onBeforeCompile(color)
  assert.ok(depth.fragmentShader.includes('vec3 twigPos = campusTwig'))
  assert.equal(depth.uniforms.campusLeafCover, color.uniforms.campusLeafCover)
  env.transition('winter', 'snow')
  env.update(new T.PerspectiveCamera(), 5)
  assert.ok(depth.uniforms.campusLeafCover.value > 0 && depth.uniforms.campusLeafCover.value < 1)
  env.dispose()
  assert.equal(tree.customDepthMaterial, undefined)
  assert.equal(other.customDepthMaterial, special)
})

test('春冬两向切换都保留足够长的半冠阶段，中断时由当前枝叶覆盖率继续', () => {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const mat = new T.MeshLambertMaterial({ alphaTest: 0.4 })
  scene.add(new T.Mesh(new T.PlaneGeometry(), mat))
  const env = createEnvironment(T, scene, { deciduous: [mat] })
  const shader = { ...T.ShaderLib.lambert, uniforms: {} }
  mat.onBeforeCompile(shader)
  const coverage = shader.uniforms.campusLeafCover
  env.set('spring', 'sunny')
  for (const season of ['winter', 'spring']) {
    env.transition(season, 'sunny')
    let previous = coverage.value
    let mixed = 0
    for (let i = 0; i < 81; i++) {
      env.update(camera, 0.1)
      const step = coverage.value - previous
      assert.ok((season === 'winter' ? -step : step) >= -1e-6)
      assert.ok(Math.abs(step) < 0.021)
      previous = coverage.value
      if (previous > 0.1 && previous < 0.9) mixed++
    }
    assert.ok(mixed >= 43)
    assert.equal(coverage.value, season === 'winter' ? 0 : 1)
  }
  env.transition('winter', 'sunny')
  env.update(camera, 4)
  const half = coverage.value
  env.transition('spring', 'sunny')
  env.update(camera, 0)
  assert.equal(coverage.value, half)
  env.dispose()
})

test('平时的秋叶随风零星落地，视点平移和暂停不会改变同一片叶的颜色与轨迹', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera()
  const crowns = Array.from({ length: 12 }, (_, i) => [i - 6, 0, -5, 7, 2, [[i - 6, 6, -5]]])
  const env = createEnvironment(T, scene, { crowns, heightAt: () => 9, leafFloor: () => 0.02 })
  env.set('autumn', 'sunny')
  env.update(camera, 0.4)
  const leaves = scene.getObjectByName('seasonal-leaves')
  assert.ok(leaves.visible && leaves.count > 0 && leaves.count <= 24)
  const matrices = leaves.instanceMatrix.array.slice(),
    colours = leaves.instanceColor.array.slice()
  camera.position.x = 0.6
  env.update(camera, 0)
  assert.deepEqual(leaves.instanceMatrix.array, matrices)
  assert.deepEqual(leaves.instanceColor.array, colours)
  env.update(camera, 0.5)
  assert.notDeepEqual(leaves.instanceMatrix.array, matrices)
  env.update(camera, 0.5, true)
  assert.equal(leaves.visible, false)
  camera.position.x = 180
  assert.equal(env.update(camera, 0.1), false)
  assert.equal(leaves.visible, false)
  env.set('autumn', 'snow')
  camera.position.x = 0
  env.update(camera, 1)
  assert.equal(leaves.visible, false)
  env.dispose()
})

test('冬天飘落到一半改选春天，已离枝的叶片不闪退，之后旧叶和芽叶都会结束', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera()
  const env = createEnvironment(T, scene, { crowns: [[3, 0, -3, 6, 3, [[3, 5, -3]]]] })
  env.transition('winter', 'sunny')
  env.update(camera, 4)
  const leaves = scene.getObjectByName('seasonal-leaves')
  const count = leaves.count
  assert.ok(count > 0)
  const matrices = leaves.instanceMatrix.array.slice(0, count * 16)
  const colours = leaves.instanceColor.array.slice(0, count * 3)
  env.transition('spring', 'sunny')
  env.update(camera, 0)
  assert.equal(leaves.count, count)
  assert.deepEqual(leaves.instanceMatrix.array.slice(0, count * 16), matrices)
  assert.deepEqual(leaves.instanceColor.array.slice(0, count * 3), colours)
  env.update(camera, 0.05)
  assert.ok(leaves.instanceMatrix.array[13] < matrices[13])
  assert.equal(env.update(camera, 8), false)
  assert.ok(!leaves.visible)
  assert.throws(() => env.update(camera, NaN), RangeError)
  env.dispose()
})
