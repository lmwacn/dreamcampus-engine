import { handwritingFonts } from './handwritingFonts.js'

let loading, ready = false

// 先整组解码，再一起登记。不能让离线页首批永久缓存的贴图取到系统替代字。
export function loadHandwritingFonts() {
  return loading ??= Promise.all(Object.entries(handwritingFonts).map(([family, data]) =>
    new FontFace(family, 'url(data:font/woff2;base64,' + data + ') format("woff2")', {
      ascentOverride: '88%', descentOverride: '12%',
    }).load()
  )).then(faces => {
    for (const face of faces) document.fonts.add(face)
    ready = true
  })
}

// 书写者控制整体倾角、宽窄和习惯笔法。行内细节单独取样，不消耗教室布局随机数。
function sequence(key) {
  let state = 2166136261
  for (const ch of String(key)) state = Math.imul(state ^ ch.codePointAt(0), 16777619)
  return () => {
    state = Math.imul(state, 1664525) + 1013904223 | 0
    return (state >>> 0) / 4294967296
  }
}

const tools = {
  chalk:     { opacity: .97, edge: .021, grain: .77 },
  pencil:    { opacity: .82, edge: 0,    grain: .51 },
  pen:       { opacity: .98, edge: .006 },
  ballpoint: { opacity: .94, edge: 0 },
  red:       { opacity: .97, edge: .014 },
  marker:    { opacity: .94, edge: .035 },
  brush:     { opacity: 1,   edge: 0 },
}

const grains = new Map()

// 粉笔和铅芯的细孔仅影响新落下的笔画，不能从黑板底漆或已有笔迹里扣掉像素。
function grainInk(c, color, grain) {
  const key = grain + ':' + color
  if (!grains.has(key)) {
    const tile = document.createElement('canvas')
    tile.width = tile.height = 64
    const ctx = tile.getContext('2d')
    const pixels = ctx.createImageData(64, 64)
    const random = sequence(key)
    for (let i = 3; i < pixels.data.length; i += 4)
      pixels.data[i] = 255 * (1 - grain * random() ** 8)
    ctx.putImageData(pixels, 0, 0)
    ctx.globalCompositeOperation = 'source-in'
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 64, 64)
    if (grains.size >= 32) grains.delete(grains.keys().next().value)
    grains.set(key, c.createPattern(tile, 'repeat'))
  }
  return grains.get(key)
}

function script(tool, pace) {
  if (tool === 'brush') return 'CampusBrush'
  if (pace >= .85) return 'CampusQuick'
  if (pace >= .58) return 'CampusRunning'
  if (pace >= .27) return 'CampusHand'
  return 'CampusKai'
}

// 只在生成图集时调用。保留原画布的对齐方式、变换、透明度及裁切区域。
export function drawHandwriting(c, text, x, y, {
  size, width = Infinity, color = c.fillStyle, tool = 'pen', writer = 0, speed = .42,
  seed = x + '/' + y, align = c.textAlign, baseline = c.textBaseline,
}) {
  if (!ready) throw new Error('绘制笔迹前请先 await loadHandwritingFonts()')
  if (!(size > 0 && Number.isFinite(size) && width > 0 && speed >= 0 && speed <= 1))
    throw new RangeError('请检查手写字号、最大宽度和书写速度')
  if (!Object.hasOwn(tools, tool)) throw new TypeError('未知书写工具 ' + tool)
  const ink = tools[tool]
  const hand = sequence(writer)
  const random = sequence(writer + '/' + seed + '/' + text)
  const face = script(tool, speed + (hand() - .5) * .28)
  const slant = (hand() - .5) * .15 + speed * .085
  const ratio = .97 + (hand() - .5) * .095
  const pressure = .86 + hand() * .28
  const drift = .012 + .062 * speed
  const phase = random() * Math.PI * 2
  const alpha = c.globalAlpha * ink.opacity
  c.save()
  try {
    // 拉丁字母使用独立硬笔字，俄语用连写字形，数字及上下标统一用文楷。
    c.font = size + 'px CampusLatin, CampusCyrillic, ' + face + ', CampusKai, KaiTi, STKaiti, cursive'
    c.textBaseline = baseline
    c.textAlign = 'center'
    c.fillStyle = ink.grain && size >= 18 && typeof color === 'string' ? grainInk(c, color, ink.grain) : color
    c.strokeStyle = color
    c.lineJoin = 'round'
    c.setLineDash([])

    // 连续几个字共用一段起伏。先按实际字宽排完，再整体缩入原来的黑板或格线。
    const glyphs = []
    let length = 0
    for (const ch of String(text).match(/\P{M}\p{M}*/gu) ?? []) {
      const wide = /\p{Script=Han}/u.test(ch)
      const sx = ratio + (random() - .5) * drift * 1.8
      const spacing = wide ? 1.045 - speed * .1 + (random() - .5) * drift : 1
      const advance = c.measureText(ch).width * sx * spacing
      glyphs.push({ ch, sx, center: length + advance / 2, wide })
      length += advance
    }
    if (!length) return
    const rtl = c.direction === 'rtl'
    const right = align === 'right' || align === (rtl ? 'start' : 'end')
    const offset = length * (align === 'center' ? .5 : right ? 1 : 0)
    c.translate(x, y)
    c.scale(Math.min(1, width / length), 1)
    for (const { ch, sx, center, wide } of glyphs) {
      if (!ch.trim()) continue
      const wave = Math.sin(phase + center / size * .87)
      const motion = wide ? drift : drift * .56
      const force = random()
      c.save()
      c.translate(center - offset, size * motion * (wave * .65 + (random() - .5) * .85))
      c.rotate(motion * (random() * 2 - 1 + wave * .35))
      c.transform(sx, 0, -slant + (random() - .5) * motion, 1 + motion * (random() * 2 - 1), 0, 0)
      c.globalAlpha = alpha * (.87 + force * .13)
      c.fillText(ch, 0, 0)
      if (ink.edge) {
        c.lineWidth = size * ink.edge * pressure * (.68 + force * .6)
        c.globalAlpha *= .65
        c.strokeText(ch, 0, 0)
      }
      c.restore()
    }
  } finally {
    c.restore()
  }
}
