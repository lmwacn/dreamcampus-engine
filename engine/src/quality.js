// 档位在创建渲染器前确定，防止一帧内反复申请多重采样、阴影与历史附件。
export const qualityNames = Object.freeze({ performance: '流畅', natural: '自然', high: '精细' })

export function readQuality(search = globalThis.location?.search ?? '') {
  const quality = new URLSearchParams(search).get('quality') ?? 'natural'
  if (!Object.hasOwn(qualityNames, quality)) throw new RangeError('不支持的画质 ' + quality)
  return quality
}

// 像素数限制与 DPR 同时生效。学校可按场景规模进一步限制默认像素预算。
export function renderBudget(small, {
  quality = readQuality(), pixels = small ? 1950000 : 4100000,
  dpr = small ? 1.5 : 2, samples = small ? 2 : 4, taps = small ? 10 : 16, scale = .5,
} = {}) {
  if (!Object.hasOwn(qualityNames, quality)) throw new RangeError('不支持的画质 ' + quality)
  const fast = quality === 'performance', fine = quality === 'high'
  const maxPixels = fast ? Math.min(pixels, small ? 920000 : 1650000) : fine ? pixels * 1.25 : pixels
  const maxDPR = fast ? 1 : fine ? Math.min(dpr * 1.2, small ? 1.75 : 2.25) : dpr
  const shadeRatio = fast ? Math.min(scale, .375) : fine && !small ? Math.min(.75, scale * 1.15) : scale
  // 遮蔽与反弹共用两张附件，每个像素还会放大为一整圈深度采样。
  // 主画面的窗棂和文字维持原分辨率，只限制这一圈采样覆盖的像素总量。
  const shadePixels = fast ? 640 * 360 : fine ? (small ? 960 * 540 : 1600 * 900)
    : small ? 800 * 450 : 1024 * 576
  return {
    quality,
    samples: fast ? 0 : samples,
    taps: fast ? Math.min(10, taps) : fine && !small ? Math.min(28, taps + 4) : taps,
    shadingScale(width, height) {
      return Math.min(shadeRatio, Math.sqrt(shadePixels / (width * height)))
    },
    // 限制副相机的线性尺寸，近景清晰度仍按镜面本身的基准尺寸决定。
    mirrorScale: fast ? .625 : fine && !small ? 1.18 : 1,
    bloomHeight: fast ? 112 : fine && !small ? 360 : small ? 144 : 240,
    pixelRatio(width, height, ratio) {
      return Math.min(ratio, maxDPR, Math.sqrt(maxPixels / (width * height)))
    },
  }
}

// 切换附件规格需要重建渲染器，由玩家显式重载机位。保留链接锚点和已选环境。
// 镜头风格只在按快门时读取，不改变漫游、时间或减弱动态的处理。
export function bindQuality(canvas, panel, clock, environment) {
  const doc = canvas.ownerDocument, win = doc.defaultView
  const quality = readQuality(win.location.search)
  canvas.dataset.quality = quality
  const menu = panel.querySelector('[data-quality-menu]')
  const apply = panel.querySelector('[data-quality-apply]')
  const cinema = panel.querySelector('[data-cinema]')
  const options = panel.querySelector('[data-photo-options]')
  const exposure = panel.querySelector('[data-photo-ev]')
  const focus = panel.querySelector('[data-photo-focus]')
  for (const [value, label] of Object.entries(qualityNames)) menu.add(new win.Option(label, value))
  menu.value = quality
  menu.onchange = () => { apply.hidden = menu.value === quality }
  if (cinema) {
    const params = new URLSearchParams(win.location.search)
    function choices(name, field, values, initial) {
      for (const [key, text] of values) field.add(new win.Option(text, key))
      const value = params.get(name) ?? initial
      if (!values.some(([key]) => key === value)) throw new RangeError('未知拍照选项 ' + name + '=' + value)
      field.value = value
    }
    choices('photoEV', exposure, [
      ['-1','−1 EV'], ['-0.5','−0.5 EV'], ['0','0 EV'], ['0.5','+0.5 EV'], ['1','+1 EV'],
    ], '0')
    choices('photoFocus', focus, [
      ['auto','自动'], ['0.6','0.6 米'], ['1.2','1.2 米'], ['clear','全清晰'],
    ], 'auto')
    cinema.checked = params.get('lens') === 'cinema'
    function sync() {
      options.hidden = !cinema.checked
      canvas.dataset.lens = cinema.checked ? 'cinema' : 'natural'
      canvas.dataset.photoEV = exposure.value
      canvas.dataset.photoFocus = focus.value
    }
    cinema.onchange = exposure.onchange = focus.onchange = sync
    sync()
  }
  apply.onclick = () => {
    const url = new URL(win.location.href)
    url.searchParams.set('quality', menu.value)
    if (cinema) {
      for (const key of ['lens', 'photoEV', 'photoFocus']) url.searchParams.delete(key)
      if (cinema.checked) {
        url.searchParams.set('lens', 'cinema')
        if (exposure.value !== '0') url.searchParams.set('photoEV', exposure.value)
        if (focus.value !== 'auto') url.searchParams.set('photoFocus', focus.value)
      }
    }
    for (const [name, value] of Object.entries(environment())) {
      if (value == null) url.searchParams.delete(name)
      else url.searchParams.set(name, value)
    }
    url.searchParams.set('time', clock.text)
    if (clock.playing) {
      const automatic = panel.querySelector('[data-cycle-mode="auto"][aria-pressed="true"]')
      url.searchParams.set('resumeCycle', automatic ? 'seasons' : '1')
    }
    else url.searchParams.delete('resumeCycle')
    win.location.assign(url.href)
  }
}

// 原片机位会先恢复拍摄时刻。应用链接的 time 后，只在本次换档继续走时。
// 消费后移除两个临时参数，避免下次手动定格或分享时又自动开始播放。
export function resumeQualityClock(clock, win = globalThis.window) {
  const params = new URLSearchParams(win.location.search)
  const mode = params.get('resumeCycle')
  if (!params.has('time') || (mode !== '1' && mode !== 'seasons')) return false
  const url = new URL(win.location.href)
  url.searchParams.delete('time')
  url.searchParams.delete('resumeCycle')
  win.history.replaceState(win.history.state, '', url)
  clock.playing = true
  return mode === 'seasons' ? 'seasons' : true
}

// 校园模型、天空和贴图会异步载入。若这期间显卡回收了上下文，等 Three 重建
// 同一个渲染器，再查询格式和样本数。丢失时得到的 null 不能当作设备能力。
export async function waitForGraphics(renderer) {
  while (renderer.getContext().isContextLost()) {
    await new Promise(resolve => {
      renderer.domElement.addEventListener('webglcontextrestored', resolve, { once: true })
    })
  }
}

// MSAA 下，细三角形可能只盖住一个子样本。若在三角形外的像素中心计算颜色，
// 线性外推会把正常顶点色变成负数。只改颜色的插值位置，保留位置和 UV 的屏幕导数。
export function sampleVertexColors(T, shader) {
  const vertex = '#include <color_pars_vertex>', fragment = '#include <color_pars_fragment>'
  // 只处理成对的标准声明。植被和派生材质可能已经在自己的编译钩子里处理过。
  if (!shader.vertexShader.includes(vertex) || !shader.fragmentShader.includes(fragment)) return
  shader.vertexShader = shader.vertexShader.replace(vertex,
    T.ShaderChunk.color_pars_vertex.replaceAll('varying ', 'centroid varying '))
  shader.fragmentShader = shader.fragmentShader.replace(fragment,
    T.ShaderChunk.color_pars_fragment.replaceAll('varying ', 'centroid varying '))
}

// 半浮点颜色附件与多重采样是两项独立能力。为当前颜色格式核对可用的样本数，
// 防止支持浮点渲染却无法解析浮点 MSAA 的设备得到不完整的帧缓冲。
export function sceneBuffer(T, renderer, budget, { floating = true, linearBytes = false } = {}) {
  const hdr = floating && renderer.extensions.has('EXT_color_buffer_float')
  const gl = renderer.getContext()
  const format = hdr ? gl.RGBA16F : linearBytes ? gl.RGBA8 : gl.SRGB8_ALPHA8
  // 部分设备只有 4×。请求 2× 会隐式上取整，导致触屏机超出附件预算。
  // 两个附件都明确支持的档位才能一起解析到深度纹理。
  let samples = 0
  if (budget.samples) {
    const color = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES)
    const depth = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES)
    const limit = Math.min(budget.samples, renderer.capabilities.maxSamples)
    for (const n of color) if (n <= limit && n > samples && depth.includes(n)) samples = n
  }
  const target = new T.WebGLRenderTarget(1, 1, {
    samples,
    depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType),
    type: hdr ? T.HalfFloatType : T.UnsignedByteType,
    colorSpace: hdr || linearBytes ? T.LinearSRGBColorSpace : T.SRGBColorSpace,
  })
  return { target, hdr }
}

// Three r180 的 PMREM 还会自行创建两张半浮点渲染目标。仅把主画面和环境
// 探针改为八位仍会使预过滤帧缓冲不完整。把与该版本分配器的接点留在这里，
// 继续用原来的立方体布局和逐级卷积，避免不同粗糙度的材质变成同一面镜子。
export function createEnvironmentFilter(T, renderer) {
  if (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'))
    return new T.PMREMGenerator(renderer)
  class ByteFilter extends T.PMREMGenerator {
    _allocateTargets() {
      const output = super._allocateTargets()
      output.texture.type = T.UnsignedByteType
      this._pingPongRenderTarget.texture.type = T.UnsignedByteType
      return output
    }
  }
  return new ByteFilter(renderer)
}
