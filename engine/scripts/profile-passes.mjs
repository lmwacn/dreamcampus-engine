// 只在显式请求分通道巡检的页面注入。函数需可单独序列化，不依赖模块作用域。
export function createPassMeter(gl) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2')
  const shaders = new WeakMap(), programs = new WeakMap()
  const secondaryTargets = new Set()
  let program, target, block, sample, state, width, height, enabled = false
  const pending = []
  // 着色器名只在编译时检查。无法从视口区分具体镜面，统一记为副相机。
  function shaderRole(source) {
    if (/#define SHADER_TYPE (MeshDepthMaterial|MeshDistanceMaterial)\b/.test(source)) return 'shadow'
    if (source.includes('gatherSurface(')) return 'shading'
    if (source.includes('previousMeter')) return 'exposure'
    if (source.includes('highlight(st+') || source.includes('uniform float streak;')) return 'highlights'
    if (source.includes('localLightMap') || source.includes('previousClip') ||
        source.includes('uniform sampler2D result;') || source.includes('uniform float aperture;')) return 'composite'
    if (source.includes('uniform float mipInt;')) return 'prefilter'
  }
  const links = { load: 0, warmup: 0, sample: 0 }
  let phase = 'load'
  const { shaderSource, attachShader, linkProgram, useProgram, bindFramebuffer, blitFramebuffer } = gl
  gl.shaderSource = function (shader, source) {
    shaders.set(shader, shaderRole(source))
    return shaderSource.apply(gl, arguments)
  }
  gl.attachShader = function (p, shader) {
    const role = shaders.get(shader)
    if (role) programs.set(p, role)
    return attachShader.apply(gl, arguments)
  }
  gl.linkProgram = function () {
    if (phase) links[phase]++
    return linkProgram.apply(gl, arguments)
  }
  gl.useProgram = function (p) {
    program = p
    return useProgram.apply(gl, arguments)
  }
  gl.bindFramebuffer = function (kind, buffer) {
    if (kind !== gl.READ_FRAMEBUFFER && target !== buffer) {
      end()
      target = buffer
    }
    return bindFramebuffer.apply(gl, arguments)
  }
  gl.blitFramebuffer = function () {
    if (!enabled) return blitFramebuffer.apply(gl, arguments)
    end()
    open('blit')
    try { return blitFramebuffer.apply(gl, arguments) }
    finally { end() }
  }

  function drop(status) {
    state = status
    for (const { query } of pending) gl.deleteQuery(query)
    pending.length = 0
  }
  function poll() {
    if (state !== 'ok') return
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) return drop('disjoint')
    while (pending.length) {
      const { query, row } = pending[0]
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT)
      if (!Number.isFinite(ns) || ns < 0) return drop('invalid')
      row.gpuMs += ns / 1e6
      gl.deleteQuery(query)
      pending.shift()
    }
  }
  function open(role) {
    const row = sample[role] ??= { passes: 0, calls: 0, triangles: 0, cpuMs: 0, gpuMs: 0 }
    row.passes++
    let query
    if (state === 'ok') {
      if (pending.length >= 128) drop('backlog')
      else {
        query = gl.createQuery()
        if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query)
        else drop('unavailable')
      }
    }
    block = { role, row, start: performance.now(), query }
    // 同步提交结束后就封口，不将下一次动画回调之前的等待算进最后一段。
    queueMicrotask(end)
  }
  function end() {
    if (!block) return
    const { row, start, query } = block
    row.cpuMs += performance.now() - start
    if (query) {
      gl.endQuery(ext.TIME_ELAPSED_EXT)
      pending.push({ query, row })
    }
    block = undefined
  }
  return {
    links,
    warmup() { phase = 'warmup' },
    start() {
      phase = 'sample'
      state = ext ? 'ok' : 'unsupported'
      if (ext) gl.getParameter(ext.GPU_DISJOINT_EXT)
      enabled = true
    },
    frame() {
      width = gl.canvas.width
      height = gl.canvas.height
      secondaryTargets.clear()
      sample = {}
    },
    draw(w, h, triangles, hasVertices = true) {
      let role = programs.get(program)
      if (!role) {
        if (!target) role = 'screen'
        else if (w === width && h === height) role = 'main'
        else role = 'secondary'
      }
      if (block?.role !== role) {
        end()
        open(role)
      }
      // 同一目标可在切换程序、解析采样或重新绑定后继续画。按实际写入的缓冲去重，
      // 同尺寸的两张镜像仍算两个目标，不把 WebGL 对象带出巡检页。
      if (role === 'secondary' && !block.counted && hasVertices && w > 0 && h > 0) {
        block.counted = true
        if (!secondaryTargets.has(target)) {
          secondaryTargets.add(target)
          const views = block.row.viewports ??= []
          views.push(w + 'x' + h)
        }
      }
      block.row.calls++
      block.row.triangles += triangles
    },
    closeFrame() {
      end()
      poll()
      return sample
    },
    async finish(next) {
      enabled = false
      phase = null
      end()
      // 只在采样结束后等剩余查询，不调用 gl.finish 或同步读取未就绪的结果。
      for (let i = 0; pending.length && i < 16; i++) {
        await next()
        poll()
      }
      if (pending.length) drop('timeout')
      return state
    },
    cancel() {
      enabled = false
      phase = null
      end()
      drop('cancelled')
    },
  }
}
