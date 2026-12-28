import { createSkyDome } from './sky.js'
import { createShadowStabilizer, fitShadowBias } from './shadowStability.js'
import { createAtmosphere } from './atmosphere.js'
import { readQuality } from './quality.js'

// 给没有独立光照管线的新学校使用。已有烘焙、反射探针或室内曝光的学校可单独用天球。
// 天空纹理由调用者持有，便于建筑玻璃和多处场地共用同一张图。
export function createOutdoorLight(T, scene, clock, texture, {
  span = 40, resolution = readQuality() === 'performance' ? 1024 : 2048, atmosphere = { blueMix: .35 },
} = {}) {
  if (!Number.isFinite(span) || span <= 0 || !Number.isInteger(resolution) || resolution < 1)
    throw new RangeError('阴影覆盖宽度和纹理分辨率必须为正')
  const air = createAtmosphere(T, atmosphere)
  clock.setCloudMap(texture.image)
  texture.wrapS = T.RepeatWrapping
  texture.needsUpdate = true
  const uniforms = {
    ...clock.uniforms, sky: { value: texture }, horizon: { value: new T.Color() },
    warm: { value: 0 }, cloud: { value: 0 }, elevation: { value: 0 }, azimuth: { value: 0 },
  }
  const sky = createSkyDome(T, uniforms, { farDepth: true })
  const sun = new T.DirectionalLight()
  const fill = new T.HemisphereLight()
  const half = span / 2
  sun.castShadow = true
  sun.shadow.mapSize.set(resolution, resolution)
  Object.assign(sun.shadow.camera, {
    left: -half, right: half, top: half, bottom: -half, near: .2, far: span * 2,
  })
  fitShadowBias(sun.shadow)
  sun.shadow.camera.updateProjectionMatrix()
  const stabilize = createShadowStabilizer(T, sun)
  scene.add(sky, sun, sun.target, fill)
  const tint = new T.Color()
  const { lerp, smoothstep } = T.MathUtils
  return {
    sun, fill, sky,
    update(dt, season, climate, eyeHeight = 0) {
      const { cloud, rain } = climate
      clock.update(dt, season, cloud, rain)
      const { elevation, azimuth, daylight, direction, warm, beam, blueHour } = clock
      uniforms.azimuth.value = azimuth
      uniforms.elevation.value = elevation
      uniforms.warm.value = warm
      uniforms.cloud.value = cloud
      const night = 1 - daylight
      const y = direction[1]
      // 日光到地平线前已逐渐熄灭，再换方向模拟月光，避免跳动的长影。
      const direct = smoothstep(y, .002, .27) * (1 - .92 * cloud) * beam
      const moon = smoothstep(-y, .02, .31) * (1 - .8 * cloud)
      sun.position.fromArray(direction).multiplyScalar((y < 0 ? -1 : 1) * span).add(sun.target.position)
      stabilize()
      sun.color.set(0xfff3dc).lerp(tint.set(0xffaa66), warm).lerp(tint.set(0x96b4f1), night)
      sun.intensity = 3.24 * direct + .061 * moon
      fill.color.set(0xc7dfff).lerp(tint.set(0xe0e2e5), cloud).lerp(tint.set(0x8dabed), night)
      fill.groundColor.set(0xe7d4bd).lerp(tint.set(0x695f67), night)
      fill.intensity = lerp(.094, 1.56 + cloud * .6 - rain * .61, daylight) + blueHour * .12
      air.setEyeHeight(eyeHeight)
      air.update(uniforms.horizon.value, scene.fog, clock, climate)
    },
    dispose() {
      air.dispose()
      scene.remove(sky, sun, sun.target, fill)
      sky.geometry.dispose()
      sky.material.dispose()
      sun.dispose()
      fill.dispose()
    },
  }
}
