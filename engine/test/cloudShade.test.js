import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three'
import { createEnvironment } from '../src/environment.js'
import { createSkyClock } from '../src/sky.js'
import { sampleVertexColors } from '../src/quality.js'

function cloudy() {
  const clock = createSkyClock({ hour: 12 })
  // 一系列有明暗交界的云带，足以分辨阴影方向与静止区域。
  const data = new Uint8Array(128 * 64 * 4)
  for (let n = 0; n < data.length; n += 4)
    data.fill(127 + Math.round(116 * Math.sin((n * Math.PI) / 64)), n, n + 4)
  clock.setCloudMap({ data, width: 128, height: 64 })
  return clock
}

function shader(mat) {
  const s = { uniforms: {}, fragmentShader: T.ShaderLib.lambert.fragmentShader }
  mat.onBeforeCompile(s)
  return s
}

test('场景绑定覆盖标准顶点色和合批副本，保留底材钩子、UV 导数和释放后的原程序', () => {
  const clock = cloudy()
  for (const [Material, library] of [[T.MeshLambertMaterial,'lambert'], [T.MeshPhongMaterial,'phong'],
    [T.MeshStandardMaterial,'standard']]) {
    const source = new Material()
    const original = source.onBeforeCompile = (s) => { s.uniforms.localTint = { value:.7 } }
    const release = clock.bindCloudShade(T, new T.Group().add(new T.Mesh(new T.BoxGeometry(),source)))
    const program = () => ({ ...T.ShaderLib[library], uniforms:{} })
    const plain = program()
    source.onBeforeCompile(plain)
    assert.match(plain.vertexShader, /#include <color_pars_vertex>/)
    const copy = source.clone()
    copy.vertexColors = true
    copy.onBeforeCompile = source.onBeforeCompile
    const colored = program()
    copy.onBeforeCompile(colored)
    assert.equal(colored.uniforms.localTint.value,.7)
    assert.ok(colored.uniforms.campusCloudRay)
    for (const stage of ['vertex','fragment']) {
      const text = colored[stage+'Shader']
      assert.match(text,/centroid varying vec3 vColor;/)
      assert.match(text,/centroid varying vec4 vColor;/)
      assert.match(text,new RegExp('#include <uv_pars_'+stage+'>'))
      assert.doesNotMatch(text,/centroid centroid/)
      assert.doesNotMatch(T.ShaderChunk['color_pars_'+stage],/centroid/)
    }
    const once = { ...colored }
    sampleVertexColors(T,colored)
    assert.deepEqual(colored,once)
    const direct = source.onBeforeCompile, windowView = program()
    direct(windowView)
    assert.ok(windowView.uniforms.campusCloudRay)
    assert.equal(windowView.uniforms.localTint.value,.7)
    release()
    assert.equal(source.onBeforeCompile,original)
  }
})

test('已有自定义颜色声明时不单独替换另一端的限定符', () => {
  for (const stage of ['vertex','fragment']) {
    const program = { ...T.ShaderLib.lambert, [stage+'Shader']:'varying vec3 customTint;' }
    const before = { ...program }
    sampleVertexColors(T,program)
    assert.deepEqual(program,before)
  }
})

test('云影沿地面移动，中心保留原有日照，暂停、阴雨和入夜不产生额外阴影', () => {
  const clock = cloudy()
  const mat = new T.MeshLambertMaterial()
  const group = new T.Group().add(new T.Mesh(new T.PlaneGeometry(), mat))
  const env = createEnvironment(T, group, { skyClock: clock })
  const { uniforms, fragmentShader } = shader(mat)
  const texture = uniforms.campusCloudShade.value
  const ray = uniforms.campusCloudRay.value
  assert.ok(ray.z > 0)
  assert.match(fragmentShader, /place\.xz - place\.y \* campusCloudRay\.xy/)
  assert.match(fragmentShader, /reflectedLight\.directDiffuse \*= shade/)
  assert.doesNotMatch(fragmentShader, /reflectedLight\.indirectDiffuse \*= shade/)
  const { data, width } = texture.image
  const mid = (data.length - 1) / 2
  assert.equal(data[mid], 128)
  assert.ok(data[mid - 4] > data[mid + 4] + 60)
  assert.equal(data[mid - (width - 1) / 2], 128)
  const start = texture.version
  const stable = data.slice()
  clock.update(0, 'summer', 0)
  assert.equal(texture.version, start)
  clock.update(9, 'summer', 0)
  assert.notDeepEqual(data, stable)
  assert.ok(data[mid + 4] < 100)
  for (const pixel of data) {
    const light = clock.beam * (1 + (128 - pixel) * ray.z)
    assert.ok(light > 0.475 && light < 1.005)
  }
  clock.update(0, 'summer', 1, 1)
  assert.equal(ray.z, 0)
  clock.set(0)
  clock.update(0, 'summer', 0)
  assert.equal(ray.z, 0)
  clock.set(12)
  assert.ok(ray.z > 0)
  env.dispose()
})

test('三个校区共享的材质只投影一次，释放最后一处才回收贴图和还原编译回调', () => {
  const clock = cloudy()
  const mat = new T.MeshStandardMaterial()
  const basic = new T.MeshBasicMaterial()
  const plain = basic.onBeforeCompile
  const facing = new T.MeshPhongMaterial()
  facing.onBeforeCompile = (s, r) => mat.onBeforeCompile(s, r)
  const original = (mat.onBeforeCompile = (s) => {
    s.uniforms.oldMap = { value: 13 }
  })
  const key = mat.customProgramCacheKey()
  const scenes = [0, 1, 2].map(() => {
    const scene = new T.Group()
    scene.add(new T.Mesh(new T.BoxGeometry(), [mat, basic, facing, mat]))
    return createEnvironment(T, scene, { skyClock: clock })
  })
  const s = shader(mat)
  assert.equal(s.uniforms.oldMap.value, 13)
  assert.equal(basic.onBeforeCompile, plain)
  assert.equal(s.fragmentShader.match(/uniform sampler2D campusCloudShade/g).length, 1)
  assert.equal(shader(facing).fragmentShader.match(/uniform sampler2D campusCloudShade/g).length, 1)
  let disposed = 0
  const texture = s.uniforms.campusCloudShade.value
  texture.addEventListener('dispose', () => disposed++)
  for (const index of [0, 2]) scenes[index].dispose()
  assert.equal(shader(mat).uniforms.campusCloudShade.value, texture)
  assert.equal(disposed, 0)
  scenes[1].dispose()
  assert.equal(disposed, 1)
  assert.equal(mat.onBeforeCompile, original)
  assert.equal(mat.customProgramCacheKey(), key)
})
