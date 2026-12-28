import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { buildCampusPlan } from '../src/construction.js'
import { rise, steps } from '../src/construction/plan.js'
import { bindFinish, finishPresets, finishShader } from '../src/finishes.js'

const kinds = ['concrete', 'tile', 'paving', 'track', 'metal', 'wood']
const materials = [
  ['standard', T.MeshStandardMaterial],
  ['phong', T.MeshPhongMaterial],
  ['lambert', T.MeshLambertMaterial],
]

test('六种表面以米标注颗粒尺度，磨亮后保留粗糙度，复用已有采样与像素宽度', () => {
  assert.deepEqual(Object.keys(finishPresets).sort(), kinds.slice().sort())
  assert.ok(Object.isFrozen(finishPresets))
  for (const kind of kinds) {
    const p = finishPresets[kind]
    assert.ok(Object.isFrozen(p))
    assert.ok(p.grain > .001 && p.grain < .02)
    assert.ok(p.height > 0 && p.height < p.grain * .1)
    assert.ok(p.bevel > .001 && p.bevel <= p.grain)
    assert.ok(p.roughness <= 1 && p.roughness > p.polish && p.polish > 0)
    assert.ok(p.metalness >= 0 && p.metalness <= 1)
    assert.ok(p.contrast > 0 && p.contrast < 1)
    const glsl = finishShader(kind)
    assert.doesNotMatch(glsl, /sampler|texture|NaN|undefined/)
    assert.ok(glsl.includes('pixelMetres / ' + p.grain))
    assert.ok(glsl.includes(p.polish + ' * worn'))
    // 分支内调用的入口不得重新取屏幕导数。
    const direct = glsl.slice(0, glsl.indexOf('vec2 campusFinish('))
    assert.match(direct, /vec2 campusFinishAt\(/)
    assert.doesNotMatch(direct, /fwidth|dFdx|dFdy/)
  }
})

test('沿用 Three 的 Lambert、Phong、Standard 着色器，只为单位盒增加边缘插值', () => {
  for (const [type, Material] of materials) {
    const original = T.ShaderLib[type]
    const keys = new Set()
    for (const kind of kinds) for (const boxEdges of [false, true]) {
      const mat = new Material()
      const version = mat.version
      assert.equal(bindFinish(mat, kind, { boxEdges }), mat)
      assert.ok(mat.version > version)
      assert.equal(mat.map, null)
      const shader = { ...original }
      mat.onBeforeCompile(shader)
      const { fragmentShader, vertexShader } = shader
      assert.match(fragmentShader, /diffuseColor.rgb \*= campusFinishValue.x/)
      assert.match(fragmentShader, /if \(campusPixel </)
      assert.equal(vertexShader.includes('campusEdges'), boxEdges)
      assert.equal(fragmentShader.includes('campusEdges'), boxEdges)
      assert.equal(fragmentShader.includes('campusBevel'), boxEdges)
      if (boxEdges) {
        assert.match(vertexShader, /campusModel \*= instanceMatrix/)
        assert.match(fragmentShader, /min\(campusEdges.xy, campusEdges.zw\)/)
        assert.match(fragmentShader, /normal = normalize\(normal \+ edge/)
        assert.doesNotMatch(vertexShader, /\btransformed\s*[-+*]?=|gl_Position\s*=/)
        assert.doesNotMatch(fragmentShader, /gl_FragDepth/)
      } else {
        assert.equal(vertexShader, original.vertexShader)
        assert.match(fragmentShader, /cameraPosition - vViewPosition/)
      }
      assert.equal(fragmentShader.includes('roughnessFactor + campusFinishValue.y'), type === 'standard')
      assert.equal(fragmentShader.includes('material.specularShininess = campusPhongExponent('), type === 'phong')
      assert.equal(fragmentShader.includes('roughnessFactor = campusFilteredRoughness('), type === 'standard')
      if (type === 'standard') {
        assert.equal(mat.roughness, finishPresets[kind].roughness)
        assert.equal(mat.metalness, finishPresets[kind].metalness)
      }
      keys.add(mat.customProgramCacheKey())
      mat.dispose()
    }
    assert.equal(keys.size, kinds.length * 2)
  }
})

test('近处的高差与底色来自同一颗粒，使用已有法线时不重复生成，粗糙度过滤发生在计算光照之前', () => {
  for (const [type, Material] of materials) {
    const original = T.ShaderLib[type]
    const map = new T.Texture()
    const mat = bindFinish(new Material({ normalMap: map }), 'wood')
    const shader = { ...original }
    mat.onBeforeCompile(shader)
    assert.equal(mat.normalMap, map)
    const glsl = shader.fragmentShader
    const samples = source => source.match(/\b(?:texture\w*\s*\(|sampler\w+)/g) ?? []
    assert.deepEqual(samples(glsl), samples(original.fragmentShader))
    assert.match(glsl, /speck = signal \* cap \* cap;/)
    assert.match(glsl, /!defined\(USE_NORMALMAP\) && !defined\(USE_BUMPMAP\)[^]*signal \* cap \* centre[^]*campusHeight \+=[^]*#endif/)
    if (type !== 'lambert') {
      const where = glsl.indexOf('campusSlopeVariance(mapN.xy)')
      assert.ok(where > glsl.indexOf('#include <normal_fragment_maps>'))
      assert.ok(where < glsl.indexOf('#include <lights_fragment_begin>'))
    }
    map.dispose()
    mat.dispose()
  }
})

test('保留原有编译回调、渲染器和缓存区分，不重复应用磨损', () => {
  const mat = new T.MeshLambertMaterial()
  const renderer = {}
  const shader = { ...T.ShaderLib.lambert }
  mat.onBeforeCompile = function (source, current) {
    assert.equal(this, mat)
    assert.equal(current, renderer)
    source.fragmentShader = 'uniform float existing;\n' + source.fragmentShader
  }
  mat.customProgramCacheKey = () => 'original-variant'
  bindFinish(mat, 'paving')
  mat.onBeforeCompile(shader, renderer)
  assert.match(shader.fragmentShader, /uniform float existing;/)
  assert.match(mat.customProgramCacheKey(), /original-variant/)
  assert.throws(() => bindFinish(mat, 'tile'), /重复绑定/)
})

test('模板教学楼的窗台和踏步共享一批柔边石材，连续楼板、圆杆和外部场地不叠加', () => {
  const hall = { id: 'hall', name: '教学楼', kind: 'building', x: 0, z: -8, width: 28, depth: 14, floors: 3 }
  const { scene, site } = buildCampusPlan(T, { spawn: { x: 0, z: 16 }, objects: [hall] })
  const batches = suffix => scene.children.filter(m => m.material?.customProgramCacheKey().endsWith('/finish/' + suffix))
  const edges = batches('tile/true')
  assert.equal(edges.length, 1)
  const size = new T.Vector3(), matrix = new T.Matrix4()
  let stairs = 0, sills = 0
  for (let i = 0; i < edges[0].count; i++) {
    edges[0].getMatrixAt(i, matrix)
    size.setFromMatrixScale(matrix)
    if (Math.abs(size.y - rise / steps) < .0001) stairs++
    if (Math.abs(size.y - .1) < .0001 && Math.abs(size.z - .45) < .0001) sills++
  }
  assert.equal(stairs, steps * (hall.floors - 1))
  assert.ok(sills >= hall.floors * 4)
  assert.equal(batches('tile/false').length, 1)
  assert.ok(batches('concrete/false').length > 0)
  for (const kind of ['wood/true', 'metal/true']) {
    const meshes = batches(kind)
    assert.ok(meshes.some(m => m.count >= 100))
    assert.ok(meshes.every(m => m.isInstancedMesh && m.geometry.type === 'BoxGeometry'))
  }
  for (const material of Object.values(site.surfaces).flat())
    assert.doesNotMatch(material.customProgramCacheKey(), /\/finish\//)
})

test('拒绝无效输入和已丢失的着色器插入点', () => {
  for (const invalid of ['toString', 'unknown', ['wood'], undefined])
    assert.throws(() => finishShader(invalid), RangeError)
  assert.throws(() => bindFinish(new T.MeshBasicMaterial(), 'wood'), TypeError)
  const mat = new T.MeshStandardMaterial()
  assert.throws(() => bindFinish(mat, 'wood', { boxEdges: 1 }), TypeError)
  bindFinish(mat, 'wood', { boxEdges: true })
  assert.throws(() => mat.onBeforeCompile({ ...T.ShaderLib.standard, vertexShader: '' }), /begin_vertex/)
  assert.throws(() => mat.onBeforeCompile({ ...T.ShaderLib.standard, fragmentShader: '' }), /color_fragment/)
  for (const chunk of ['normal_fragment_maps', 'roughnessmap_fragment']) {
    const shader = { ...T.ShaderLib.standard }
    shader.fragmentShader = shader.fragmentShader.replace('#include <' + chunk + '>', '')
    assert.throws(() => mat.onBeforeCompile(shader), new RegExp(chunk))
  }
})
