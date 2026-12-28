// 同一支承面由内到外，偏移量随层级递增。
const layers = { surface: 1, paint: 2, contact: 3, debris: 4 }

// 返回 Three.js 材质参数。深度测试、写入和混合仍由实际材质决定。
export function overlayDepth(layer, { fixed = false } = {}) {
  if (typeof layer !== 'string' || !Object.hasOwn(layers, layer))
    throw new RangeError('贴面层需为 surface、paint、contact 或 debris')
  if (typeof fixed !== 'boolean') throw new TypeError('fixed 需为布尔值')
  // 不同分片的共面三角形在插值时会有舍入差。每层多留三个深度单位，
  // 斜视时增加十分之一个像素的深度变化量，避免整像素偏移穿过前景。
  // 已经有实体间距的跑道面漆、墙贴可只用较小的常量偏移。
  const level = layers[layer]
  return {
    polygonOffset: true,
    polygonOffsetFactor: fixed ? 0 : -level / 10,
    polygonOffsetUnits: -level * (fixed ? 2 : 3),
  }
}
