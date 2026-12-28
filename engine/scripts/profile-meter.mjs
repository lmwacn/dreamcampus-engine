// 仅由 profile-render 注入独立巡检页面。只包装场景的 WebGL 2 实例，正常漫游不加载。
export function installMeter(createPassMeter) {
  const getContext = HTMLCanvasElement.prototype.getContext
  let meter
  HTMLCanvasElement.prototype.getContext = function (...args) {
    const gl = getContext.apply(this, args)
    if (!meter && this.id === 'scene' && args[0] === 'webgl2' && gl) {
      meter = createMeter(gl)
      window.sampleCampus = meter
    }
    return gl
  }

  function createMeter(gl) {
    const passes = createPassMeter?.(gl)
    const canvas = gl.canvas
    let calls = 0, triangles = 0, collecting = false, firstDraw
    // 绑定点只在分配/释放存储时查询。主循环不读取像素、不等待 GPU 完成。
    const allocations = new WeakMap(), attached = new WeakSet()
    const sizes = new Map()
    let bytes = 0, peak = 0, peakBySize = {}, incomplete = false
    const bpp = new Map()
    for (const [n, names] of [
      [1, 'R8 STENCIL_INDEX8'], [2, 'RG8 R16F DEPTH_COMPONENT16 RGB565 RGB5_A1 RGBA4'],
      [3, 'RGB8 SRGB8'], [4, 'RGBA8 SRGB8_ALPHA8 RG16F R32F R11F_G11F_B10F DEPTH_COMPONENT24 DEPTH_COMPONENT32F DEPTH24_STENCIL8'],
      [6, 'RGB16F'], [8, 'RGBA16F RG32F DEPTH32F_STENCIL8'], [12, 'RGB32F'], [16, 'RGBA32F'],
    ]) for (const name of names.split(' ')) bpp.set(gl[name], n)

    function adjust(obj, direction) {
      const info = allocations.get(obj)
      if (!info) {
        incomplete = true
        return
      }
      const delta = direction * info.bytes
      bytes += delta
      const next = (sizes.get(info.size) ?? 0) + delta
      if (next) sizes.set(info.size, next)
      else sizes.delete(info.size)
      if (collecting && bytes > peak) {
        peak = bytes
        peakBySize = Object.fromEntries(sizes)
      }
    }
    function record(obj, format, w, h, layers = 1, levels = 1) {
      if (!obj) return
      const size = bpp.get(format)
      let pixels = 0
      for (let i = 0; i < levels; i++) pixels += Math.max(1, w >> i) * Math.max(1, h >> i)
      if (attached.has(obj)) adjust(obj, -1)
      allocations.set(obj, size ? { size: w + 'x' + h, bytes: pixels * layers * size } : null)
      if (attached.has(obj)) adjust(obj, 1)
    }
    function attach(obj) {
      if (!obj || attached.has(obj)) return
      attached.add(obj)
      adjust(obj, 1)
    }
    function release(obj) {
      if (attached.delete(obj)) adjust(obj, -1)
      allocations.delete(obj)
    }
    function observe(name, before, receiver = gl) {
      const original = receiver[name]
      receiver[name] = function (...args) {
        before(...args)
        return original.apply(receiver, args)
      }
    }
    function storage(target, levels, format, w, h) {
      const cube = target === gl.TEXTURE_CUBE_MAP ||
        (target >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && target <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z)
      record(gl.getParameter(cube ? gl.TEXTURE_BINDING_CUBE_MAP : gl.TEXTURE_BINDING_2D), format, w, h, cube ? 6 : 1, levels)
    }
    observe('texStorage2D', storage)
    observe('texImage2D', (target, level, format, w, h, border, pixelFormat, dataType, source) => {
      if (!level && source === null) storage(target, 1, format, w, h)
    })
    const renderbuffer = (_, samples, format, w, h) =>
      record(gl.getParameter(gl.RENDERBUFFER_BINDING), format, w, h, Math.max(1, samples))
    observe('renderbufferStorage', (target, ...args) => renderbuffer(target, 1, ...args))
    observe('renderbufferStorageMultisample', renderbuffer)
    const attachment = (_, point, target, obj) => attach(obj)
    observe('framebufferTexture2D', attachment)
    observe('framebufferRenderbuffer', attachment)
    observe('framebufferTextureLayer', (_, point, obj) => attach(obj))
    observe('deleteTexture', release)
    observe('deleteRenderbuffer', release)
    const msaa = gl.getExtension('WEBGL_multisampled_render_to_texture')
    if (msaa) {
      observe('renderbufferStorageMultisampleEXT', renderbuffer, msaa)
      observe('framebufferTexture2DMultisampleEXT', attachment, msaa)
    }

    // 视图矩阵朝向和相机在水平面的位置可直接验证移动，无需逐帧截图。
    const locations = new WeakSet(), locate = gl.getUniformLocation
    let viewportWidth = gl.drawingBufferWidth, viewportHeight = gl.drawingBufferHeight, pose = null
    let viewportCounts, currentView, frameNumber = 0
    gl.getUniformLocation = function (program, name) {
      const location = locate.call(gl, program, name)
      if (location && name === 'viewMatrix') locations.add(location)
      return location
    }
    observe('viewport', (x, y, w, h) => {
      viewportWidth = w
      viewportHeight = h
      currentView = null
    })
    const matrix = gl.uniformMatrix4fv
    gl.uniformMatrix4fv = function (location, transpose, m) {
      if (collecting && !pose && locations.has(location) && viewportWidth === canvas.width &&
          viewportHeight === canvas.height && Math.hypot(m[2], m[10]) > .01) {
        const pos = i => -(m[i] * m[12] + m[i + 1] * m[13] + m[i + 2] * m[14])
        pose = { yaw: Math.atan2(m[2], m[10]), x: pos(0), z: pos(8) }
      }
      return matrix.apply(gl, arguments)
    }
    function count(mode, n, instances) {
      if (!collecting) return
      if (!calls) firstDraw = performance.now()
      // 按视口汇总工作量，不将相同尺寸的不同反射面误认成具体的渲染通道。
      if (!currentView) {
        const size = viewportWidth + 'x' + viewportHeight
        currentView = viewportCounts[size] ??= { frames: 0, calls: 0, triangles: 0 }
      }
      if (currentView.last !== frameNumber) {
        currentView.last = frameNumber
        currentView.frames++
      }
      let submitted = 0
      if (mode === gl.TRIANGLES) submitted = Math.floor(n / 3) * instances
      else if (mode === gl.TRIANGLE_STRIP || mode === gl.TRIANGLE_FAN) submitted = Math.max(0, n - 2) * instances
      passes?.draw(viewportWidth, viewportHeight, submitted, n > 0 && instances > 0)
      calls++
      triangles += submitted
      currentView.calls++
      currentView.triangles += submitted
    }
    for (const [name, size, inst] of [
      ['drawArrays', 2], ['drawElements', 1], ['drawArraysInstanced', 2, 3], ['drawElementsInstanced', 1, 4],
    ]) {
      const draw = gl[name]
      gl[name] = function () {
        count(arguments[0], arguments[size], inst ? arguments[inst] : 1)
        return draw.apply(gl, arguments)
      }
    }

    return async ({ motion, warmup, duration }) => {
      const frames = [], raf = []
      const keys = { turn: ['BracketRight', 'BracketLeft'], walk: ['KeyW', 'KeyS'], idle: [] }[motion]
      let active, lost = false
      const lose = () => { lost = true }
      const next = () => new Promise(resolve => requestAnimationFrame(resolve))
      function command(code) {
        if (active === code) return
        if (active) canvas.dispatchEvent(new KeyboardEvent('keyup', { code: active, bubbles: true }))
        active = code
        if (code && canvas.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true })))
          throw new Error('场景没有接收按键 ' + code)
      }
      function visible() {
        if (lost || document.hidden || !document.hasFocus() || document.activeElement !== canvas)
          throw new Error('采样中场景失去焦点')
        if (gl.isContextLost()) throw new Error('WebGL 上下文丢失')
      }
      window.addEventListener('blur', lose)
      document.addEventListener('visibilitychange', lose)
      canvas.addEventListener('blur', lose)
      try {
        passes?.warmup()
        let now = await next()
        for (const [seconds, measure] of [[warmup, false], [duration, true]]) {
          const start = now
          if (measure) {
            passes?.start()
            collecting = true
            viewportCounts = {}
            currentView = null
            peak = bytes
            peakBySize = Object.fromEntries(sizes)
            raf.push(now)
          }
          while (now - start < seconds * 1000) {
            visible()
            calls = triangles = 0
            frameNumber++
            pose = null
            if (measure) passes?.frame()
            command(keys[Math.floor((now - start) / 1000) % 2])
            now = await next()
            if (measure) {
              raf.push(now)
              const stages = passes?.closeFrame()
              if (calls) frames.push({ t: firstDraw, calls, triangles, pose, stages })
            }
          }
          collecting = false
          command()
        }
        visible()
        const gpuTimer = await passes?.finish(next)
        const error = gl.getError()
        if (error) throw new Error('WebGL 错误 0x' + error.toString(16))
        const debug = gl.getExtension('WEBGL_debug_renderer_info')
        for (const view of Object.values(viewportCounts)) delete view.last
        return { frames, raf, gpuTimer, programLinks: passes?.links,
          targetPeakBytes: peak, peakBySize, incomplete, viewportCounts,
          renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
          width: canvas.width, height: canvas.height, quality: canvas.dataset.quality ?? null }
      } finally {
        collecting = false
        passes?.cancel()
        command()
        window.removeEventListener('blur', lose)
        document.removeEventListener('visibilitychange', lose)
        canvas.removeEventListener('blur', lose)
      }
    }
  }
}
