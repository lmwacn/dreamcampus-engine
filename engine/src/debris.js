import { overlayDepth } from './overlay.js'

// 地表碎物只接收场景筛过的落点。叶片与杂物各自合批，雨雪变化不重建网格。
const tau = 2 * Math.PI
function generator(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
}

// 纹理按实物尺寸绘制，独立于浏览器字体和画布，远处使用缩小后的平均颜色。
function surface(T, leaf) {
  const random = generator(314)
  const w = leaf ? 128 : 256,
    h = leaf ? 64 : 256
  const bytes = new Uint8ClampedArray(w * h * 4)
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = i % 128,
        y = j % 128
      const grain = random() - 0.5
      const offset = (j * w + i) * 4
      let r = 255,
        g = 255,
        b = 255,
        alpha = 255
      if (leaf) {
        const d = Math.abs(y - 31.5)
        const vein = (x - d * (0.78 + 0.003 * x) + 51 + (y < 32 ? 6 : 0)) % 17
        const edge = Math.max(0, (d - 23) / 9)
        const mottle = Math.cos(0.25 * x + Math.sin(0.6 * y)) * Math.sin(0.43 * y + 0.06 * x)
        const value = 211 + grain * 52 + mottle * 23 - edge * 54
        const light = d < 1 ? 58 : vein < 1.4 ? 28 : vein < 2.4 ? -36 : 0
        r = value + light + 12
        g = value + light - edge * 17
        b = value + light - 8
        if (d > 29 + 1.8 * Math.sin(0.61 * x) + grain * 2 || (d > 24 && mottle > 0.83)) alpha = 0
      } else if (i < 128 && j < 128) {
        // 练习纸的横格、红色边线，撕口处露出毛边。
        r = 237 + grain * 20
        g = 232 + grain * 19
        b = 212 + grain * 17
        if (x % 11 === 0) {
          r -= 77
          g -= 48
          b -= 17
        }
        if (y === 98 || y === 100) {
          r -= 16
          g -= 84
          b -= 59
        }
        if (x < 6 + grain * 4 + 3 * Math.sin(y * 0.23) || y < 4 + 3 * grain) alpha = 0
      } else if (j < 128) {
        // 热敏小票上的浅灰行、金额栏和条码。
        const line = x % 6 < 2 && x > 28 && x < 104 && ((y > 19 && y < 62) || (y > 83 && y < 111))
        const bar = x > 9 && x < 23 && y > 25 && y < 103 && ((y * 47) % 11 < 5 || y % 5 === 1)
        const ink = bar ? 149 : line && random() > 0.23 ? 105 : x === 106 && y > 14 && y < 114 ? 90 : 0
        r = 235 + grain * 16 - ink
        g = r - 2
        b = r - 10
      } else if (i < 128) {
        // 小包装开口两端是压花封边，中间留一条未印刷的弧带。
        const band = y + 18 * Math.sin(0.034 * x)
        const seal = x < 16 || x > 111
        const trim = (band > 47 && band < 82) || Math.abs(band - 92) < 2
        const tone = grain * 16 + (seal ? (x % 3 ? -12 : -48) : 0)
        r = (trim ? 243 : 174) + tone
        g = (trim ? 226 : 64) + tone
        b = (trim ? 186 : 33) + tone
        if (x < 4 + (y % 5) || x > 123 - (y % 5)) alpha = 0
      }
      bytes[offset] = r
      bytes[offset + 1] = g
      bytes[offset + 2] = b
      bytes[offset + 3] = alpha
    }
  }
  const map = new T.DataTexture(new Uint8Array(bytes.buffer), w, h)
  map.colorSpace = T.SRGBColorSpace
  map.generateMipmaps = true
  map.minFilter = T.LinearMipmapLinearFilter
  map.magFilter = T.LinearFilter
  map.anisotropy = 4
  map.needsUpdate = true
  return map
}

const ochres = [0x9a672e, 0xb27c32, 0xb69240, 0x9c7837, 0x756335, 0x998746]
function blade(vertex, index, random, color) {
  const length = 0.062 + 0.061 * random()
  const width = length * (0.32 + 0.25 * random())
  const bend = (random() - 0.5) * 0.42
  const curl = length * (0.035 + random() * 0.092)
  color.setHex(ochres[Math.floor(random() * ochres.length)])
  const extent = 0.437 + random() * 0.06
  const span = random() < 0.5 ? [0.09, 0.83, 1, 0.78, 0.42, 0.02] : [0.065, 0.53, 0.91, 1, 0.6, 0.025]
  let k
  for (let i = 0; i < span.length; i++) {
    const t = i / 5
    const mid = width * bend * Math.sin(t * Math.PI)
    const lift = curl * (t - 0.4) ** 2 * 2
    for (const side of [-1, 0, 1]) {
      const v = side * span[i] * (0.41 + 0.09 * random())
      k = vertex(
        length * (t - 0.5),
        mid + width * v,
        lift + Math.abs(v) * curl * (0.7 + random()),
        t,
        0.5 + extent * side,
        0.86 + 0.48 * random(),
        0.57,
      )
    }
    if (i) index.push(k - 5, k - 4, k - 2, k - 2, k - 4, k - 1, k - 4, k - 3, k - 1, k - 1, k - 3, k)
  }
  const stem = vertex(-length * 0.64, -0.00077, 0.001, 0.01, 0.5, 0.61, 0.38)
  vertex(-length * 0.64, 0.00077, 0.001, 0.01, 0.5, 0.69, 0.38)
  index.push(stem, stem + 1, stem - 18, stem - 18, stem + 1, stem - 16)
  return [length, width]
}

function scrap(vertex, index, random, color, kind) {
  const foil = kind === 'wrapper',
    receipt = kind === 'receipt'
  const length = (receipt ? 0.103 : foil ? 0.079 : 0.058) + random() * 0.039
  const width = receipt ? 0.055 : length * (0.48 + random() * 0.32)
  const arch = foil ? 0.013 : 0.004 + 0.009 * random()
  const fold = random() > 0.5 ? 1 : -1
  color.setHex(foil && random() > 0.48 ? 0xf6c980 : 0xffffff)
  for (let i = 0; i <= 6; i++) {
    const t = i / 6
    for (let j = 0; j <= 4; j++) {
      const v = j / 4
      const ridge = foil ? (1 - Math.abs(t * 2 - 1)) * (j % 2 ? 0.52 : 0.18) : 0.06
      const curl = Math.max(0, (t - 0.5) * fold + 0.6 * v - 0.56)
      const lift = arch * (ridge + 2.5 * curl ** 2 + (foil ? 0.68 : 0.27) * random())
      const k = vertex(
        (t - 0.5 + (random() - 0.5) * (foil ? 0.027 : 0.068)) * length,
        (v - 0.5 + (random() - 0.5) * 0.061) * width,
        i === 3 && j === 2 ? 0 : lift,
        ((receipt ? 1 : 0) + 0.012 + 0.976 * t) / 2,
        ((foil ? 1 : 0) + 0.012 + 0.976 * v) / 2,
        0.79 + 0.21 * random(),
        foil ? 0.06 : 0.74,
      )
      if (i && j) index.push(k - 6, k - 5, k, k - 6, k, k - 1)
    }
  }
  return [length, width]
}

// 瓶盖开口朝上，内壁和底部压暗，外缘有塑料滚花。
function cap(vertex, index, random, color) {
  color.setHex(random() < 0.65 ? 0x33769e : 0xad483b)
  const n = 40
  const center = vertex(0, 0, 0.001, 0.75, 0.75, 0.62, 0)
  let ring = 0
  for (const [radius, h, light] of [
    [0.012, 0.001, 0.47],
    [0.013, 0.0105, 0.74],
    [0.0146, 0.011, 1.24],
    [0.015, 0.0095, 0.94],
    [0.015, 0, 0.61],
  ]) {
    for (let i = 0; i < n; i++) {
      const groove = i % 2 && ring > 2
      const a = (tau * i) / n,
        r = groove ? radius - 0.00037 : radius
      const k = vertex(r * Math.cos(a), r * Math.sin(a), h, 0.75, 0.75, groove ? 0.72 * light : light, 0)
      const next = i + 1 === n ? k + 1 - n : k + 1
      if (ring) index.push(k - n, next - n, next, k - n, next, k)
      else index.push(center, next, k)
    }
    ring++
  }
  return [0.032, 0.032]
}

export function scatter(T, group, sites, leaf) {
  const positions = [],
    colors = [],
    uv = [],
    index = [],
    soaked = [],
    ends = [0]
  const shade = [],
    opacity = [],
    shadowIndex = []
  const color = new T.Color()
  const order = sites.slice()
  if (leaf) {
    // 原始落点往往沿树池排好序，洗牌让春夏稀疏的叶片也能分布到各街区。
    const random = generator(721)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      const swap = order[i]
      order[i] = order[j]
      order[j] = swap
    }
  }
  for (const [x, y, z, kind = 'paper'] of order) {
    const random = generator(
      Math.imul(Math.round(x * 1000), 73856093) ^ Math.imul(Math.round(z * 1000), 19349663),
    )
    const a = random() * tau,
      c = Math.cos(a),
      s = Math.sin(a)
    function vertex(u, v, h, tx, ty, light, flatten) {
      positions.push(x + c * u - s * v, y + 0.00085 + h, z + s * u + c * v)
      colors.push(color.r * light, color.g * light, color.b * light)
      uv.push(tx, ty)
      soaked.push(0, -h * flatten, 0)
      return positions.length / 3 - 1
    }
    const [length, width] = leaf
      ? blade(vertex, index, random, color)
      : kind === 'cap'
        ? cap(vertex, index, random, color)
        : scrap(vertex, index, random, color, kind)
    ends.push(index.length)
    // 椭圆接触影贴在支承面，边缘透明。与物件共用可见顺序，雪完全覆盖后不留黑斑。
    const start = shade.length / 3
    shade.push(x, y + 0.00036, z)
    opacity.push(0.025, 0.016, 0.009, 0.58)
    for (let i = 0; i < 8; i++) {
      const u = Math.cos((tau * i) / 8) * length * 0.64
      const v = Math.sin((tau * i) / 8) * width * 0.72
      shade.push(x + c * u - s * v, y + 0.00036, z + s * u + c * v)
      opacity.push(0.025, 0.016, 0.009, 0)
      shadowIndex.push(start, start + 1 + ((i + 1) % 8), start + 1 + i)
    }
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  geometry.morphTargetsRelative = true
  geometry.morphAttributes.position = [new T.Float32BufferAttribute(soaked, 3)]
  const material = new T.MeshPhongMaterial({
    ...overlayDepth('debris'),
    vertexColors: true,
    map: surface(T, leaf),
    alphaTest: 0.45,
    side: T.DoubleSide,
  })
  const mesh = new T.Mesh(geometry, material)
  mesh.name = leaf ? 'leaves' : 'paper'
  mesh.receiveShadow = true
  const contact = new T.BufferGeometry()
  contact.setAttribute('position', new T.Float32BufferAttribute(shade, 3))
  contact.setAttribute('color', new T.Float32BufferAttribute(opacity, 4))
  contact.setIndex(shadowIndex)
  const shadow = new T.Mesh(
    contact,
    new T.MeshBasicMaterial({
      ...overlayDepth('contact'),
      transparent: true,
      depthWrite: false,
      vertexColors: true,
    }),
  )
  shadow.name = mesh.name + '-contact'
  group.add(mesh, shadow)
  return (wet, fraction) => {
    const count = Math.round(sites.length * fraction)
    geometry.setDrawRange(0, ends[count])
    contact.setDrawRange(0, count * 24)
    mesh.visible = shadow.visible = count > 0
    mesh.morphTargetInfluences[0] = wet
    material.color.setScalar(1 - wet * (leaf ? 0.32 : 0.36))
    material.specular.setScalar((leaf ? 0.012 : 0.022) + wet * 0.061)
    material.shininess = 9 + wet * 42
  }
}
