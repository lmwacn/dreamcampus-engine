import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three'
import { canopyLight, canopyWind, samplePlantColors, shootVigor, weatherWind } from '../src/canopy.js'

test('细枝和草尖在覆盖范围内插值颜色，不改纹理导数和其他材质的着色器', () => {
  for (const { vertexShader, fragmentShader } of [T.ShaderLib.lambert, T.ShaderLib.phong]) {
    const shader = { vertexShader, fragmentShader }
    samplePlantColors(T, shader)
    for (const stage of ['vertex', 'fragment']) {
      const code = shader[stage + 'Shader']
      assert.match(code, /centroid varying vec3 vColor;/)
      assert.match(code, /centroid varying vec4 vColor;/)
      assert.match(code, new RegExp('#include <uv_pars_' + stage + '>'))
      assert.doesNotMatch(T.ShaderChunk['color_pars_' + stage], /centroid/)
    }
    const once = { ...shader }
    samplePlantColors(T, shader)
    assert.deepEqual(shader, once)
  }
})

test('同一枝条的生长差异与植树次序无关，随空间位置和枝向连续变化', () => {
  const row = Array.from({ length: 233 }, (_, i) => i * .713 - 37)
  const at = x => shootVigor(x, 4.26, -11, .57)
  const values = row.map(at)
  for (const x of row) {
    assert.ok(Math.abs(at(x)) <= 1)
    assert.ok(Math.abs(at(x + .01) - at(x)) < .01)
    assert.ok(Math.abs(shootVigor(x, 4.26, -11, .57 + 2 * Math.PI) - at(x)) < 1e-12)
  }
  assert.deepEqual(row.reverse().map(at), values.reverse())
  // 支持同一排中出现向外舒展的枝束和发育较弱的疏枝。
  assert.ok(Math.max(...values) > .5)
  assert.ok(Math.min(...values) < -.5)
})

test('树冠与近处叶片共用实际降水和积雪，不需要额外采样或重建材质', () => {
  const rain = { value: 0 }, snow = { value: .4 }
  const shaders = [{ uniforms: {} }, { uniforms: {} }]
  for (const shader of shaders) {
    const wind = weatherWind(shader, rain, snow)
    assert.equal(shader.uniforms.campusShower, rain)
    assert.equal(shader.uniforms.campusSnowLoad, snow)
    assert.doesNotMatch(wind + canopyLight, /sampler2D|texture\s*\(/)
  }
  rain.value = .9
  snow.value = 0
  assert.equal(shaders[1].uniforms.campusShower.value, .9)
  assert.equal(shaders[0].uniforms.campusSnowLoad.value, 0)
  assert.doesNotMatch(canopyWind, /campusShower|campusSnowLoad/)
  assert.throws(() => weatherWind(shaders[0], rain, {}), /积雪量/)
  assert.throws(() => weatherWind(shaders[0], rain, snow, 'other'), /画质/)
})

test('流畅档省掉细风，三个档位都在摆动归零后停止计算远景风场', () => {
  const climate = { value: 0 }
  let last = 0
  for (const quality of ['performance', 'natural', 'high']) {
    const wind = weatherWind({ uniforms: {} }, climate, climate, quality)
    const [, near, far] = wind.match(/float scale = .*smoothstep\((\d+)\.,(\d+)\.,range\)\);/)
    assert.ok(+near < +far && +far > last)
    last = +far
    const stop = wind.indexOf('if (range>=' + far + '.) return vec3(0.);')
    assert.ok(stop >= 0 && stop < wind.indexOf('sin('))
    assert.equal(wind.match(/sin\(/g).length, quality === 'performance' ? 2 : 4)
  }
})

test('叶面层次不增加贴图或逐像素噪声，逆光区分叶片两侧，远景跳过独立亮点', () => {
  assert.doesNotMatch(canopyLight, /sampler|texture|\b(?:sin|cos|pow|exp|fract)\s*\(/)
  assert.match(canopyLight, /max\(footprint.x,footprint.y\)/)
  assert.match(canopyLight, /-viewSide\*sunSide/)
  const gloss = canopyLight.slice(canopyLight.indexOf('float leafGlint('))
  assert.match(gloss, /if \(detail<=0\.\) return 0\.;\s+vec3 ray/)
})
