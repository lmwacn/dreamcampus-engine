import { qualityNames, readQuality } from './quality.js'

// 天空、镜像与场景共用线性 RGB 地平线色。雾仍由 Three 的原材质计算，不加全屏通道。
const palette = {
  clear: 0xc2d3df, warm: 0xffc195, cloud: 0xb3bec2, rain: 0xaab9c4,
  snow: 0xd4dce3, night: 0x1b2331, blue: 0x66779e,
}

function mix(a, b, amount) {
  return a + (b - a) * amount
}

// 低层水汽与降水分开。雨停后暂时使用湿地能见度，放晴时再恢复清晰。
// 线性雾的 near 和 far 用米，指数雾 density 用每米的系数。
function visibility(levels, clock, cloud, wet, rain, snow) {
  const daylight = mix(levels.clear, levels.warm, clock.warm)
  const clear = mix(levels.night, daylight, clock.daylight)
  let value = mix(clear, levels.cloud, cloud)
  if (levels.wet !== undefined) value = mix(value, levels.wet, wet)
  return mix(mix(value, levels.rain, rain), levels.snow, snow)
}

const relativeDensity = { clear: 1, warm: 1.17, night: 1.12, cloud: 1.13, wet: 1.07, rain: 1.44, snow: 1.68 }

function levels(values) {
  if (values) return { warm: values.clear, night: values.clear, ...values }
}

export function createAtmosphere(T, { colors, blueMix = .68, density, near, far } = {}) {
  const shades = { ...palette, ...colors }
  for (const key in shades) shades[key] = new T.Color(shades[key])
  if (!!near !== !!far || (density && near)) throw new TypeError('请提供一组线性雾距离或指数雾密度')
  if (near || density) {
    density = levels(density)
    near = levels(near)
    far = levels(far)
    for (const key in relativeDensity) {
      const start = (density ?? near)[key]
      if (key === 'wet' && start === undefined && far?.wet === undefined) continue
      if (!Number.isFinite(start) || start < 0 || (far && (!Number.isFinite(far[key]) || far[key] <= start)))
        throw new RangeError('无效的雾距离或密度 ' + key)
    }
  }
  let fog, baseDensity, baseNear, baseFar, groundDensity, groundNear, groundFar
  let lift = 0, thin = 0

  // 只修正随视点抬高而减少的低层水汽，保留高空的雨幕和雪幕。每次从地面标定值
  // 出发，避免每次转身累乘，也不让水洼或镜面中倒置的相机改变主视图的雾量。
  function applyHeight() {
    const clear = thin * lift
    if (fog.isFogExp2) fog.density = groundDensity * (1 - clear)
    else {
      // 只推远起雾位置，最远端仍在相机裁面之前完全融入天色。
      fog.near = mix(groundNear, groundFar, clear)
      fog.far = groundFar
    }
  }
  function setEyeHeight(y) {
    if (!Number.isFinite(y)) throw new TypeError('雾的观察高度必须为有限米数')
    const next = T.MathUtils.smoothstep(y, 8, 135)
    if (lift === next) return
    lift = next
    if (fog) applyHeight()
  }
  function dispose() {
    if (!fog) return
    if (fog.isFogExp2) fog.density = baseDensity
    else {
      fog.near = baseNear
      fog.far = baseFar
    }
    fog = undefined
  }
  function update(horizon, target, clock, climate, veil = 0) {
    const { cloud, rain = 0, wet = 0, flakes = 0 } = climate
    const damp = Math.max(wet, rain)
    // 夜深时直接取夜色，避免其它分量的舍入误差反复让按雾色复用的镜像失效。
    if (clock.daylight === 0) horizon.copy(shades.night)
    else {
      horizon.copy(shades.clear).lerp(shades.warm, clock.warm).lerp(shades.cloud, cloud)
      if (shades.veil) horizon.lerp(shades.veil, veil)
      if (shades.wet) horizon.lerp(shades.wet, damp)
      horizon.lerp(shades.rain, rain).lerp(shades.snow, flakes).lerp(shades.night, 1 - clock.daylight)
    }
    horizon.lerp(shades.blue, clock.blueHour * blueMix)
    // 允许独立导出天球，不创建场景雾。无校内标定时从本场景的原始能见度按比例调整。
    if (target !== fog) {
      if (target && (target.isFogExp2 ? near : !target.isFog || density))
        throw new TypeError('雾的类型和能见度标定不一致')
      dispose()
      fog = target
      if (!fog) return
      baseDensity = fog.density
      baseNear = fog.near
      baseFar = fog.far
    }
    if (!fog) return
    fog.color.copy(horizon)
    thin = .18 - .12 * Math.max(rain, flakes)
    if (density) groundDensity = visibility(density, clock, cloud, damp, rain, flakes)
    else if (near) {
      groundNear = visibility(near, clock, cloud, damp, rain, flakes)
      groundFar = visibility(far, clock, cloud, damp, rain, flakes)
    } else {
      const scale = visibility(relativeDensity, clock, cloud, damp, rain, flakes)
      if (fog.isFogExp2) groundDensity = baseDensity * scale
      else {
        groundNear = baseNear / scale
        groundFar = baseFar / scale
      }
    }
    applyHeight()
  }
  return { update, setEyeHeight, dispose }
}

// 地面、远图继续共用稳定投影。性能档缩小纹理而不收窄投影范围，避免边缘突然缺影。
export function shadowResolution(maxSize, small, quality = readQuality(), distant = false) {
  if (!Object.hasOwn(qualityNames, quality)) throw new RangeError('不支持的画质 ' + quality)
  const size = quality === 'performance' ? (small ? 1024 : 2048)
    : small ? (quality === 'high' ? 3072 : 2048) : 4096
  // 远处只需要远图提供建筑体块与树冠投影。自然档给近图保留完整分辨率。
  const far = quality === 'performance' ? 1024 : quality === 'natural' ? (small ? 1536 : 3072) : size
  return Math.min(maxSize, distant ? far : size)
}

// bands 按最低高度递增。上升时及时扩大覆盖，下降时留出一步高度，避免跨阈值时来回重建。
export function shadowExtent(y, previous, bands) {
  for (let i = bands.length - 1; i > 0; --i) {
    const [height, radius] = bands[i]
    if (y > height - (previous >= radius ? .75 : 0)) return radius
  }
  return bands[0][1]
}
