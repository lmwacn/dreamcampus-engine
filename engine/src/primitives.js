// 每个建模器独享单位几何体。emit 接收可长期保存的独立矩阵，
// 是否左乘房间坐标、按材质分组、登记活动门等由宿主决定。
export function createPrimitives(T, emit) {
  const cube = new T.BoxGeometry()
  const sphere = new T.IcosahedronGeometry(1, 1)
  const flat = new T.PlaneGeometry()
  const tubes = new Map()
  const units = new Set([cube, sphere, flat])
  const transform = new T.Object3D()
  const axis = new T.Vector3(0, 1, 0), dir = new T.Vector3()

  function submit(g, m) {
    transform.updateMatrix()
    emit(g, m, transform.matrix.clone())
  }
  // 学校建模调用约定为偏航、俯仰、翻滚，角度用弧度。
  function place(g, x, y, z, w, h, d, m, ry = 0, rx = 0, rz = 0) {
    transform.position.set(x, y, z)
    transform.scale.set(w, h, d)
    transform.rotation.set(rx, ry, rz, 'YXZ')
    submit(g, m)
  }
  function box(x, y, z, w, h, d, m, ry = 0, rx = 0, rz = 0) {
    place(cube, x, y, z, w, h, d, m, ry, rx, rz)
  }
  function panel(x, y, z, w, h, m, ry = 0, rx = 0, rz = 0) {
    place(flat, x, y, z, w, h, 1, m, ry, rx, rz)
  }
  function ball(x, y, z, w, h, d, m) {
    place(sphere, x, y, z, w, h, d, m)
  }
  function rod(x, y, z, u, v, t, r, m, n = 8) {
    if (!tubes.has(n)) {
      const tube = new T.CylinderGeometry(1, 1, 1, n)
      tubes.set(n, tube)
      units.add(tube)
    }
    dir.set(u - x, v - y, t - z)
    transform.position.set((x + u) / 2, (y + v) / 2, (z + t) / 2)
    transform.scale.set(r, dir.length(), r)
    transform.quaternion.setFromUnitVectors(axis, dir.normalize())
    submit(tubes.get(n), m)
  }
  return { cube, units, place, box, panel, ball, rod }
}

// 挤出轮廓的共线点会生成三顶点法线全为零的空面。投影取整后它偶尔能盖住
// 一个采样点，法线归一化产生的 NaN 会沿倒影的 mipmap 和镜头高光扩散。
function removeEmptyFaces(geo) {
  const normal = geo.attributes.normal
  const empty = []
  for (let i = 0; i < normal.count; i += 3) {
    let j = i
    while (j < i + 3 && normal.getX(j) === 0 && normal.getY(j) === 0 && normal.getZ(j) === 0) j++
    if (j === i + 3) empty.push(i)
  }
  if (!empty.length) return

  // 只移动有效的连续区间。保留原有缓冲类型、归一化标记和各属性间的对应关系。
  const buffers = new Set(Object.values(geo.attributes).map(a => a.isInterleavedBufferAttribute ? a.data : a))
  for (const attr of buffers) {
    const stride = attr.stride ?? attr.itemSize
    let start = empty[0], write = start
    for (const index of empty) {
      if (index > start) attr.array.copyWithin(write * stride, start * stride, index * stride)
      write += index - start
      start = index + 3
    }
    attr.array.copyWithin(write * stride, start * stride)
    attr.count -= empty.length * 3
    attr.array = attr.array.subarray(0, attr.count * stride)
  }
  function offset(index) {
    let result = index
    for (const start of empty) {
      if (start >= index) break
      result -= Math.min(3, index - start)
    }
    return result
  }
  for (const range of [...geo.groups, geo.drawRange]) {
    const end = offset(range.start + range.count)
    range.start = offset(range.start)
    range.count = end - range.start
  }
  geo.groups = geo.groups.filter(group => group.count > 0)
}

// 传入已经展开并设置好局部贴图坐标的独立几何。先转到房间，再转到世界，
// 保留已有的顶点颜色和 UV，补齐合并网格必需的属性。
export function prepareMerge(T, geo, tint, x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0, parent) {
  geo.applyMatrix4(new T.Matrix4().makeRotationFromEuler(new T.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z))
  if (parent) geo.applyMatrix4(parent)
  if (!geo.attributes.normal) geo.computeVertexNormals()
  if (geo.type === 'ExtrudeGeometry' && !geo.index) removeEmptyFaces(geo)
  const count = geo.attributes.position.count
  if (!geo.attributes.uv) geo.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2))
  if (!geo.attributes.color) {
    const color = new T.Color(tint), colors = new Float32Array(count * 3)
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i)
    geo.setAttribute('color', new T.BufferAttribute(colors, 3))
  }
}

// 画布始终按原始尺寸绘制。移动端缩图、贴面偏移由学校选用。
export function createPaintTools(T, { context, fit, letteringOptions } = {}) {
  function paint(w, h, draw) {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    draw(canvas.getContext('2d', context), w, h)
    const tex = new T.CanvasTexture(fit ? fit(canvas) : canvas)
    tex.colorSpace = T.SRGBColorSpace
    tex.anisotropy = 4
    return tex
  }
  function material(color, options = {}) {
    return new T.MeshLambertMaterial({ color, ...options })
  }
  function lettering(str, color, weight = 700, w = 1024, h = 128, font = 'PingFang SC, Microsoft YaHei, sans-serif') {
    const tex = paint(w, h, c => {
      c.fillStyle = color
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.font = weight + ' ' + Math.round(h * 0.87) + 'px ' + font
      Array.from(str).forEach((s, i) => c.fillText(s, ((i + 0.5) * w) / str.length, h * 0.53, w / str.length))
    })
    return material(0xffffff, { ...letteringOptions, map: tex, side: T.DoubleSide, alphaTest: 0.36 })
  }
  function contactShadow(options) {
    const map = paint(128, 128, c => {
      const grad = c.createRadialGradient(64, 64, 3, 64, 64, 64)
      grad.addColorStop(0, '#130f09')
      grad.addColorStop(0.48, '#130f0990')
      grad.addColorStop(1, '#130f0900')
      c.fillStyle = grad
      c.fillRect(0, 0, 128, 128)
    })
    return new T.MeshBasicMaterial({ map, transparent: true, opacity: 0.35, depthWrite: false, ...options })
  }
  function stuccoMap(rand) {
    const map = paint(512, 512, (c, w, h) => {
      const pixels = c.createImageData(w, h)
      for (let i = 0; i < pixels.data.length; i += 4) {
        const v = rand() * 236 + 9
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = v
        pixels.data[i + 3] = 255
      }
      c.putImageData(pixels, 0, 0)
    })
    map.colorSpace = T.NoColorSpace
    map.wrapS = map.wrapT = T.RepeatWrapping
    return map
  }
  return { paint, material, lettering, contactShadow, stuccoMap }
}

export { drawHandwriting, loadHandwritingFonts } from './handwriting.js'
