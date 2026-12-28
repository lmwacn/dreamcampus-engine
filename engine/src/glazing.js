import { createReflectionClip, createReflectionCoverage } from './reflection.js'
export {
  createReflectionBudget, createReflectionSchedule, createReflectionClip, createReflectionCoverage, createReflectionLevels,
} from './reflection.js'

// 法线朝向由宿主保留，正反面可用不同的基准反射率。给掠射角处的点积限幅，
// 避免在半精度缓冲中对负底数求 pow，扩散时把一个异常像素放大为整片亮斑。
export const glassOptics = /* glsl */ `
  float campusGrazing(float cosine, float power) {
    return pow(1. - min(1., abs(cosine)), power);
  }
  float campusGlassOpacity(float reflection, float absorption) {
    return 1. - (1. - clamp(reflection, 0., 1.)) * (1. - clamp(absorption, 0., 1.));
  }
  // 从玻璃平面沿视线向窗内投影，分出侧壁、窗台、过梁。深度和开口按米计。
  // 只有投影被窗洞挡住的位置出现饰面，中央仍能透见实际室内。
  vec3 campusWindowReveal(vec2 uv, vec2 span, vec2 slope, float depth) {
    vec2 p = uv * span + slope * depth;
    vec2 aa = clamp(.55 * fwidth(p), vec2(.004), vec2(.15));
    vec2 low = 1. - smoothstep(-aa, aa, p);
    vec2 high = smoothstep(span - aa, span + aa, p);
    return vec3((low.x + high.x) * max(0., 1. - low.y - high.y), low.y, high.y);
  }
`

// 镜面和门洞共用斜截视锥。保留原透视投影横、纵分量，支持偏轴相机。
// 使用相机原始投影的逆矩阵，斜截完成后同步更新逆矩阵。
export function createPlaneClip(T) {
  const plane = new T.Plane(), clip = new T.Vector4(), corner = new T.Vector4()
  return (camera, normal, anchor) => {
    plane.setFromNormalAndCoplanarPoint(normal, anchor).applyMatrix4(camera.matrixWorldInverse)
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
    const pm = camera.projectionMatrix
    corner.set(Math.sign(clip.x), Math.sign(clip.y), 1, 1).applyMatrix4(camera.projectionMatrixInverse)
    const denominator = clip.dot(corner)
    if (denominator <= .000001) return false
    clip.multiplyScalar(2 / denominator)
    const m = pm.elements
    m[2] = clip.x
    m[6] = clip.y
    m[10] = clip.z + 1
    m[14] = clip.w
    camera.projectionMatrixInverse.copy(pm).invert()
    return true
  }
}

// 调用方决定取景范围、可见物体与色彩空间。所有相机均使用世界坐标。
export function reflectCamera(mirror, source, normal, distance, look) {
  source.getWorldDirection(look)
  mirror.position.setFromMatrixPosition(source.matrixWorld).addScaledVector(normal, -2 * distance)
  mirror.up.setFromMatrixColumn(source.matrixWorld, 1).normalize().reflect(normal)
  mirror.lookAt(look.reflect(normal).add(mirror.position))
  mirror.updateMatrixWorld(true)
}

// 同一贴图既可用于立面，也可用于地板、水面。只有旧视锥覆盖新画面四角，
// 眼位视差、裁剪、天气和像素预算均允许时才复用。失败不登记缓存。
export function createPlanarMirror(T, target) {
  const camera = new T.PerspectiveCamera()
  const projection = new T.Matrix4(), eye = new T.Vector3(), anchor = new T.Vector3()
  const ray = new T.Vector3(), normal = new T.Vector3()
  const rigPosition = new T.Vector3(), corner = new T.Vector4()
  const clip = createPlaneClip(T)
  let lastAxis, lastSide, lastPosition, lastCut, lastState, lastMargin, lastFar, valid = false
  const covered = createReflectionCoverage(T)
  // 视口边缘即使已转出旧图，窗户本身可能仍完整地落在旧图内。只查选中
  // 立面当前可见分区的四角，同一面墙上新出现的开间也必须在旧图内。
  function coversWindows(pane) {
    const horizontal = pane.axis === 'x' ? 'z' : 'x'
    let visible = false
    for (const part of pane.parts) {
      if (!part.inView) continue
      visible = true
      const { min, max } = part.bounds
      for (let i = 0; i < 4; i++) {
        corner.set(min.x, i & 1 ? max.y : min.y, min.z, 1)
        if (i & 2) corner[horizontal] = max[horizontal]
        corner.applyMatrix4(projection)
        if (Math.max(Math.abs(corner.x), Math.abs(corner.y)) > corner.w * .945) return false
      }
    }
    return visible
  }
  function invalidate() { valid = false }
  function capture(source, {
    axis, side, position, cut = position, width, height, margin = 1.16, reach = .08, state, pane, reserve = .028, budget,
  }, draw) {
    if ((axis !== 'x' && axis !== 'y' && axis !== 'z') || (side !== 1 && side !== -1) ||
        !Number.isFinite(position) || !Number.isFinite(cut) || !(margin >= 1) ||
        !(width > 0 && height > 0) || !Number.isFinite(width * height * margin) || !(reserve >= 0 && reserve < 1))
      throw new RangeError('镜面需要有效的朝向、位置与取景尺寸')
    source.updateWorldMatrix(true, false)
    const at = source.parent ? rigPosition.setFromMatrixPosition(source.matrixWorld) : source.position
    const w = Math.max(1, Math.ceil(width * margin - 1e-9)), h = Math.max(1, Math.ceil(height * margin - 1e-9))
    normal.set(0, 0, 0)[axis] = side
    anchor.set(0, 0, 0)[axis] = position
    const reusable = valid && target.width === w && target.height === h && lastState === state &&
        lastAxis === axis && lastSide === side && lastPosition === position && lastCut === cut &&
        lastMargin === margin && lastFar === source.far &&
        eye.distanceToSquared(at) < reach * reach &&
        (covered(source, camera, normal, anchor, reserve) || (pane && coversWindows(pane)))
    if (reusable) {
      if (!budget?.motion(eye, reach)) return target.texture
    } else budget?.claim(true)
    valid = false
    reflectCamera(camera, source, normal, side * (at[axis] - position), ray)
    camera.near = source.near
    camera.far = source.far
    const pm = camera.projectionMatrix.copy(source.projectionMatrix)
    pm.elements[0] /= margin
    pm.elements[5] /= margin
    pm.elements[8] /= -margin
    pm.elements[9] /= margin
    camera.projectionMatrixInverse.copy(pm).invert()
    ray.set(0, 0, 0)
    ray[axis] = cut
    if (!clip(camera, normal, ray)) return null
    target.setSize(w, h)
    draw(camera, target)
    projection.multiplyMatrices(pm, camera.matrixWorldInverse)
    eye.copy(at)
    lastAxis = axis
    lastSide = side
    lastPosition = position
    lastCut = cut
    lastState = state
    lastMargin = margin
    lastFar = source.far
    valid = true
    return target.texture
  }
  return { capture, invalidate, eye, projection, camera, dispose() { invalidate(); target.dispose() } }
}

// 平行、同一进深的窗格在一张镜像上取样。从实际外窗读取墙面，
// 不给每扇窗再造一台相机。近距离按一两个开间分组，避免空白山墙触发采集。
export function collectFacades(T, scene, eligible) {
  const planes = []
  const mx = new T.Matrix4()
  const normal = new T.Vector3(),
    p = new T.Vector3()
  scene.traverse((obj) => {
    if (!obj.isInstancedMesh || !eligible(obj)) return
    for (let i = 0; i < obj.count; i++) {
      obj.getMatrixAt(i, mx)
      mx.premultiply(obj.matrixWorld)
      p.setFromMatrixPosition(mx)
      normal.setFromMatrixColumn(mx, 2).normalize()
      const axis = Math.abs(normal.x) > Math.abs(normal.z) ? 'x' : 'z'
      if (Math.abs(normal[axis]) < 0.999) continue
      const a = axis === 'x' ? 'z' : 'x'
      // 薄盒窗两侧各有一个外表面；单面窗以面片正向区分室内外。
      const sign = obj.geometry.type === 'BoxGeometry' ? 0 : Math.sign(normal[axis])
      const pos = p[axis]
      let group = planes.find((g) => g.axis === axis && sign === g.sign && Math.abs(pos - g.pos) < 0.035)
      if (!group) {
        group = { axis, sign, pos, box: new T.Box3(), parts: [], score: 0, weight: 0, side: sign }
        planes.push(group)
      }
      const region = Math.floor(p[a] / 9) + '/' + Math.floor(p.y / 7)
      let strip = group.parts.find((c) => c.region === region)
      if (!strip) {
        strip = { region, bounds: new T.Box3(), area: 0 }
        group.parts.push(strip)
      }
      const e = mx.elements
      const width = Math.hypot(e[0], e[1], e[2]),
        height = Math.hypot(e[4], e[5], e[6])
      strip.area += width * height
      for (const s of [-1, 1]) {
        p.setFromMatrixPosition(mx)
        p[a] += s * width * 0.5
        p.y += s * height * 0.5
        strip.bounds.expandByPoint(p)
      }
      group.box.union(strip.bounds)
    }
  })
  return planes
}

export function chooseFacades(T, planes, eye, frustum, inside, mobile, maxRange = 95, frontOnly = false) {
  let first, second
  for (const g of planes) {
    const gap = eye[g.axis] - g.pos
    const dist = Math.abs(gap)
    const outer = g.sign === 0 || gap * g.sign > 0
    const far = Math.min(maxRange, outer ? (inside ? 16 : 95) : inside ? 13 : 6)
    const prev = g.weight
    g.score = g.weight = 0
    if ((frontOnly && !outer) || dist < 0.07 || dist > far ||
        g.box.distanceToPoint(eye) > far || !frustum.intersectsBox(g.box))
      continue
    let area = 0,
      min = far
    for (const part of g.parts) {
      part.inView = frustum.intersectsBox(part.bounds)
      if (!part.inView) continue
      const range = part.bounds.distanceToPoint(eye)
      if (range >= far) continue
      min = Math.min(min, range)
      area += (part.area * dist) / ((range * range + 1.25) * (range + 0.43))
    }
    // 以视野里的投影面积排序，近处玻璃优先。前一帧的选择留少量余量，防止转角跳动。
    const weight =
      (1 - T.MathUtils.smoothstep(min, far * 0.61, far)) * T.MathUtils.smoothstep(dist, 0.071, 0.39)
    const score = weight * area * (outer ? 1 : 0.57)
    const limit = mobile ? 0.017 : 0.006
    if (score <= limit) continue
    g.score = score * (prev > 0 ? 1.11 : 1)
    g.weight = weight * T.MathUtils.smoothstep(score, limit, limit * 3.4)
    g.side = Math.sign(gap)
    if (!first || first.score < g.score) {
      second = first
      first = g
    } else if (!second || second.score < g.score) second = g
  }
  if (mobile || second?.score < 0.024) second = undefined
  for (const plane of planes) if (plane !== first && plane !== second) plane.weight = 0
  return [first, second]
}

// 单张重点玻璃倒影。晴天按面片粗糙度取不同层级，室内反向观察、相邻墙面
// 与缓存以外的边缘保留天空和本校原有的环境采样。
export const facadeReflection = /* glsl */ `
  uniform sampler2D campusFacadeMap;
  uniform mat4 campusFacadeProjection;
  uniform vec4 campusFacadePlane;
  vec3 campusFacadeReflection(vec3 environment, vec3 point, vec3 outward, float roughness) {
    vec2 n = campusFacadePlane.xy;
    float gap = abs(dot(point.xz, n) - campusFacadePlane.z);
    float w = campusFacadePlane.w * step(.997, dot(outward.xz, n)) * (1. - smoothstep(.045, .14, gap));
    if (w <= 0.) return environment;
    vec4 clip = campusFacadeProjection * vec4(point, 1.);
    vec2 uv = .5 + .5 * clip.xy / max(.001, clip.w);
    vec2 edge = min(uv, 1. - uv);
    w *= step(.001, clip.w) * smoothstep(0., .07, min(edge.x, edge.y));
    vec3 image = textureLod(campusFacadeMap, uv, .28 + 3.2 * clamp(roughness, 0., 1.)).rgb;
    return mix(environment, image, w);
  }
`

export function facadeUniforms(T) {
  return {
    campusFacadeMap: { value: null },
    campusFacadeProjection: { value: new T.Matrix4() },
    campusFacadePlane: { value: new T.Vector4(0, 0, 0, 0) },
  }
}

// 天气分档沿用场地的 reflectionPhase，叶色和太阳位置按小步长重拍。
export function facadeState(phase, grass, hour) {
  return phase + '/' + Math.round(grass * 8) + '/' + Math.round(hour * 12)
}

// 启用实景玻璃时再创建。宿主决定哪些窗可参与、镜像中绘制哪些建筑。
// 固定立面成组采集，改变布局后调用 reset 重建索引，切换场景自动失效。
export function createFacadeMirror(T, renderer, {
  uniforms, eligible, draw = (scene, camera) => renderer.render(scene, camera), maxSize = 512, maxRange = 36,
  maxScale = .48,
}) {
  if (!(maxScale > 0 && maxScale <= 1)) throw new RangeError('外窗取景比例应大于 0 且不超过 1')
  const target = new T.WebGLRenderTarget(1, 1, {
    colorSpace: T.SRGBColorSpace, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter,
  })
  const mirror = createPlanarMirror(T, target)
  const frustum = new T.Frustum(), matrix = new T.Matrix4(), eye = new T.Vector3()
  const clip = createReflectionClip()
  const plane = uniforms.campusFacadePlane.value
  let current, groups, drawing = false
  function clear() {
    uniforms.campusFacadeMap.value = null
    plane.w = 0
  }
  function reset() {
    clear()
    mirror.invalidate()
    groups = current = undefined
  }
  function capture(scene, source, width, height, state, budget) {
    if (drawing) return
    clear()
    if (current !== scene) {
      reset()
      scene.updateMatrixWorld()
      groups = collectFacades(T, scene, eligible)
      current = scene
    }
    source.getWorldPosition(eye)
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(source.projectionMatrix, source.matrixWorldInverse))
    const [pane] = chooseFacades(T, groups, eye, frustum, false, true, maxRange, true)
    if (!pane) return
    const { axis, side, pos } = pane
    const distance = Math.abs(eye[axis] - pos)
    const margin = 1.18
    const scale = Math.min(maxScale, maxSize / Math.max(width, height)) / margin
    const texture = mirror.capture(source, {
      axis, side, pane, position: pos, cut: pos + side * Math.min(.12, distance * .6),
      width: width * scale, height: height * scale, margin,
      reach: Math.min(.45, .018 + distance * .015), state, budget,
    }, (camera, output) => {
      drawing = true
      const previous = renderer.getRenderTarget()
      const { autoUpdate, needsUpdate } = renderer.shadowMap
      try {
        renderer.shadowMap.autoUpdate = false
        renderer.shadowMap.needsUpdate = false
        renderer.setRenderTarget(output)
        draw(scene, camera, clip.pane(camera.position, pane, .08))
      } finally {
        renderer.setRenderTarget(previous)
        renderer.shadowMap.autoUpdate = autoUpdate
        renderer.shadowMap.needsUpdate = needsUpdate
        drawing = false
      }
    })
    if (!texture) return
    uniforms.campusFacadeMap.value = texture
    uniforms.campusFacadeProjection.value.copy(mirror.projection)
    plane.set(axis === 'x' ? side : 0, axis === 'z' ? side : 0, side * pos, pane.weight)
  }
  return { capture, clear, reset, invalidate: mirror.invalidate, dispose() { reset(); mirror.dispose() } }
}
