import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { createAtmosphere, shadowExtent, shadowResolution } from '../src/atmosphere.js'
import { createCampusCycle, createOutdoorLight } from '../src/campus.js'

const noon = { warm: 0, daylight: 1, blueHour: 0 }
const dry = { cloud: 0 }
const rain = { cloud: 1, rain: 1, wet: 1 }
const density = { clear: .0013, warm: .0022, cloud: .00217, rain: .00444, snow: .0071 }
const near = { clear: 72, warm: 34, night: 34, cloud: 28, wet: 127, rain: 36, snow: 12 }
const far = { clear: 403, cloud: 380, wet: 301, rain: 253, snow: 178 }

test('地平线与雾色一致，保留独立导出、低云和蓝调时段的色彩', () => {
  const horizon = new T.Color()
  const fog = new T.FogExp2()
  const air = createAtmosphere(T, { colors: { clear: 0xc8d7e4, warm: 0xffbb92, veil: 0xdad7d2 }, density })
  air.update(horizon, null, noon, dry)
  assert.equal(horizon.getHex(), 0xc8d7e4)
  air.update(horizon, fog, { ...noon, warm: 1 }, dry)
  assert.equal(horizon.getHex(), 0xffbb92)
  assert.equal(fog.density, density.warm)
  air.update(horizon, fog, noon, { cloud: 1 }, 1)
  assert.equal(fog.color.getHex(), 0xdad7d2)
  assert.equal(fog.density, density.cloud)
  air.update(horizon, fog, { warm: .2, daylight: 0, blueHour: 1 }, rain)
  assert.ok(fog.color.equals(horizon))
  assert.ok(horizon.equals(new T.Color(0x1b2331).lerp(new T.Color(0x66779e), .68)))
  assert.equal(fog.density, density.rain)
})

test('地面保留手工设置，飞行时低层水汽变薄，雨中仍保留雨幕，落地和切场不累加', () => {
  const horizon = new T.Color()
  const fog = new T.FogExp2(0xeeeeee, .003)
  const air = createAtmosphere(T, { density })
  air.update(horizon, fog, noon, dry)
  fog.density = .0011
  air.setEyeHeight(1.76)
  air.setEyeHeight(3.08)
  assert.equal(fog.density, .0011)
  air.setEyeHeight(135)
  const thin = fog.density
  assert.ok(thin < density.clear)
  air.update(horizon, fog, noon, dry)
  assert.equal(fog.density, thin)
  air.update(horizon, fog, noon, rain)
  assert.ok(fog.density / density.rain > thin / density.clear)
  air.setEyeHeight(1.8)
  assert.equal(fog.density, density.rain)
  air.update(horizon, null, noon, dry)
  assert.equal(fog.density, .003)
})

test('线性雾在下雨、雨后和下雪时使用不同能见度，远处不穿过近处', () => {
  const horizon = new T.Color()
  const fog = new T.Fog(0xdceefc, 13, 400)
  const air = createAtmosphere(T, { near, far })
  for (const [climate, start, end] of [
    [dry, 72, 403], [rain, 36, 253], [{ cloud: 1, wet: 1 }, 127, 301], [{ cloud: 1, flakes: 1 }, 12, 178],
  ]) {
    air.update(horizon, fog, noon, climate)
    assert.equal(fog.near, start)
    assert.equal(fog.far, end)
    air.setEyeHeight(88)
    assert.ok(fog.near > start && fog.near < end)
    assert.equal(fog.far, end)
    air.setEyeHeight(0)
    assert.equal(fog.near, start)
    assert.equal(fog.far, end)
  }
  for (let i = 0; i <= 100; i++) {
    const f = i / 100
    air.update(horizon, fog, noon, { cloud: 1, wet: 1 - f, rain: 1 - f, flakes: f })
    assert.ok(fog.near >= 0 && fog.near < fog.far && Number.isFinite(fog.far))
  }
  air.dispose()
  assert.deepEqual([fog.near, fog.far], [13, 400])
})

test('默认室外灯按场地原有雾距使用天气与观测高度；卸载后恢复原距离', () => {
  const scene = new T.Scene()
  scene.fog = new T.Fog(0xc2d3df, 42, 155)
  const { clock } = createCampusCycle()
  const texture = new T.DataTexture(new Uint8Array(32 * 16 * 4).fill(200), 32, 16)
  const rig = createOutdoorLight(T, scene, clock, texture)
  rig.update(0, 'summer', { ...dry, rain: 0 })
  assert.deepEqual([scene.fog.near, scene.fog.far], [42, 155])
  rig.update(0, 'summer', rain)
  const rainy = scene.fog.near
  assert.ok(rainy < 42 && scene.fog.far < 155)
  rig.update(0, 'summer', rain, 120)
  assert.ok(rainy < scene.fog.near && scene.fog.far < 155)
  rig.dispose()
  assert.deepEqual([scene.fog.near, scene.fog.far], [42, 155])
  texture.dispose()
})

test('拒绝缺项、反向雾距和不匹配的场景雾，不把错误写入着色器', () => {
  assert.throws(() => createAtmosphere(T, { near }), TypeError)
  assert.throws(() => createAtmosphere(T, { near, far, density }), TypeError)
  assert.throws(() => createAtmosphere(T, { near, far: { ...far, cloud: 12 } }), RangeError)
  assert.throws(() => createAtmosphere(T, { density: { clear: 1 } }), RangeError)
  const air = createAtmosphere(T, { density })
  const fog = new T.Fog()
  for (let i = 0; i < 2; i++)
    assert.throws(() => air.update(new T.Color(), fog, noon, dry), TypeError)
  assert.throws(() => air.setEyeHeight(NaN), TypeError)
})

test('阴影质量遵循硬件上限和远图预算，飞行时反复经过分档边界不抖动', () => {
  assert.equal(shadowResolution(8192, false, 'natural'), 4096)
  assert.equal(shadowResolution(8192, true, 'natural'), 2048)
  assert.equal(shadowResolution(8192, true, 'natural', true), 1536)
  assert.equal(shadowResolution(8192, false, 'natural', true), 3072)
  assert.equal(shadowResolution(8192, false, 'high', true), 4096)
  assert.equal(shadowResolution(4096, false, 'performance'), 2048)
  assert.equal(shadowResolution(4096, false, 'performance', true), 1024)
  assert.equal(shadowResolution(4096, true, 'performance'), 1024)
  assert.equal(shadowResolution(4096, true, 'high'), 3072)
  assert.equal(shadowResolution(1024, false, 'high'), 1024)
  assert.throws(() => shadowResolution(8192, false, 'invalid'), RangeError)
  const bands = [[0, 85], [6, 125], [21, 221]]
  let radius = 85
  const path = [6, 6.1, 5.96, 6.01, 21.3, 20.99, 20, 4.5]
  assert.deepEqual(path.map(y => radius = shadowExtent(y, radius, bands)), [85, 125, 125, 125, 221, 221, 125, 85])
})
