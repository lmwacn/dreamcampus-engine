// 跟随相机时只让平行光阴影图平移整数个纹素。将余数留在正交投影里，
// 不移动太阳或目标点，避免改变物体受光、行人的影子方向和下一次跟随判定。
export function createShadowStabilizer(T, light) {
  if (!light.isDirectionalLight || !light.shadow.camera.isOrthographicCamera || light.shadow.camera.view?.enabled)
    throw new TypeError('阴影稳定需要使用完整正交视口的平行光')
  const anchor = light.target.position.clone()
  const basis = new T.Matrix4(), axis = new T.Vector3(), delta = new T.Vector3()
  function residual(value) { return value - Math.round(value) }

  return function stabilize() {
    const target = light.target.position
    // 太阳自身转动时保持原有偏移，避免原地延时摄影时整张图来回跳动。
    if (target.equals(anchor)) return false
    const { camera, mapSize } = light.shadow
    const { x: w, y: h } = mapSize
    const { left, right, bottom, top, zoom, view } = camera
    // 与 LightShadow.updateMatrices 的 lookAt 使用同一组基向量，包括垂直光。
    basis.lookAt(light.position, target, camera.up)
    delta.subVectors(target, anchor)
    const dx = delta.dot(axis.setFromMatrixColumn(basis, 0)) * w * zoom / (right - left)
    const dy = delta.dot(axis.setFromMatrixColumn(basis, 1)) * h * zoom / (top - bottom)
    // 视口从左上角计数，Y 偏移与光源相机的向上方向相反。
    const x = residual((view?.enabled ? view.offsetX * w / view.fullWidth : 0) - dx)
    const y = residual((view?.enabled ? view.offsetY * h / view.fullHeight : 0) + dy)
    camera.setViewOffset(w, h, x, y, w, h)
    anchor.copy(target)
    return true
  }
}

// normal、depth 是各自方向的纹素数。低分辨率贴图给偏移设米制上限，
// 避免薄墙漏光。Three 的法线偏移用场景单位，深度偏移用裁剪区间的比例。
export function fitShadowBias(shadow, { normal = 1, depth = .6, limit = .055 } = {}) {
  const { camera, mapSize } = shadow
  const x = (camera.right - camera.left) / (mapSize.x * camera.zoom)
  const y = (camera.top - camera.bottom) / (mapSize.y * camera.zoom)
  const range = camera.far - camera.near
  if (!camera.isOrthographicCamera || ![x, y, range, limit].every(n => Number.isFinite(n) && n > 0))
    throw new RangeError('平行光阴影的纹素尺寸和深度范围必须为正')
  if (![normal, depth].every(n => Number.isFinite(n) && n >= 0))
    throw new RangeError('平行光阴影偏移的纹素数必须为非负有限值')
  const step = Math.min(Math.max(x, y), limit)
  shadow.normalBias = step * normal
  shadow.bias = -step * depth / range
}
