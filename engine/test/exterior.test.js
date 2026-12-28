import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { bindSurfaces } from '../src/exterior.js'

test('晴天干地，草坪和墙面在下雨、积雪时按各自用途更新，释放后恢复本校材质', () => {
  const slab = new T.MeshPhongMaterial(), wall = new T.MeshStandardMaterial(), grass = new T.MeshLambertMaterial()
  const kinds = { paving: [slab], facade: [wall], lawn: [grass] }
  const before = slab.onBeforeCompile, key = slab.customProgramCacheKey()
  const finish = bindSurfaces(kinds, {})
  assert.notEqual(slab.customProgramCacheKey(), key)
  const shaders = [slab, wall, grass].map(mat => {
    const shader = { uniforms: {}, fragmentShader: '#include <color_fragment>' }
    mat.onBeforeCompile(shader)
    assert.equal(shader.uniforms.campusWet.value, 0)
    assert.equal(shader.uniforms.campusSnow.value, 0)
    return shader
  })
  assert.match(shaders[0].fragmentShader, /joint/)
  assert.match(shaders[1].fragmentShader, /trace/)
  assert.match(shaders[2].fragmentShader, /grassPatch/)
  finish.update({ wet: .25, snow: .76 })
  for (const { uniforms } of shaders) {
    assert.equal(uniforms.campusWet.value, .25)
    assert.equal(uniforms.campusSnow.value, .76)
  }
  finish.dispose()
  assert.equal(slab.onBeforeCompile, before)
  assert.equal(slab.customProgramCacheKey(), key)
  for (const m of [slab, wall, grass]) m.dispose()
})

test('玻璃使用同一片云和同一个雨迹时钟，重复或未知用途提前报错', () => {
  const pane = new T.MeshLambertMaterial()
  const before = pane.onBeforeCompile
  assert.throws(() => bindSurfaces({ glass: [pane], facade: [pane] }, {}), /同一材质/)
  assert.throws(() => bindSurfaces({ unknown: [] }, {}), TypeError)
  assert.throws(() => bindSurfaces({ paving: [null] }, {}), TypeError)
  assert.equal(pane.onBeforeCompile, before)
  const sky = { campusStorm: { value: .93 }, campusRainTime: { value: 1 }, campusFlow: { value: [] } }
  const finish = bindSurfaces({ glass: [pane] }, sky)
  const shader = { uniforms: {}, fragmentShader: '#include <opaque_fragment>' }
  pane.onBeforeCompile(shader)
  assert.match(shader.fragmentShader, /skyRadiance/)
  assert.equal(shader.uniforms.campusFlow, sky.campusFlow)
  assert.equal(shader.uniforms.campusRunletRain, sky.campusStorm)
  assert.equal(shader.uniforms.campusRunletTime, sky.campusRainTime)
  finish.dispose()
  assert.equal(pane.onBeforeCompile, before)
  pane.dispose()
})
