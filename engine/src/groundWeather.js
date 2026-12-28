import { createPlanarMirror } from './glazing.js'
import { readQuality } from './quality.js'

// 所有噪声和涟漪锚定在世界坐标。场地决定水位、坡度、路面颗粒与檐下遮挡。
export const groundPattern = /* glsl */ `
  float campusGroundHash(vec2 p) {
    vec3 v = fract(p.xyx * vec3(.1031,.1030,.0973));
    v += dot(v, v.yzx + 33.33);
    return fract((v.x + v.y) * v.z);
  }
  float campusGroundNoise(vec2 p) {
    vec2 q = floor(p), f = fract(p);
    f = f*f*(3.-2.*f);
    return mix(mix(campusGroundHash(q), campusGroundHash(q+vec2(1.,0.)), f.x),
               mix(campusGroundHash(q+vec2(0.,1.)), campusGroundHash(q+1.), f.x), f.y);
  }
`

// 薄水膜的屏幕合成只需要视角反射率与镜像边界，不带入噪声和雨圈。
export const waterOptics = /* glsl */ `
  float campusWaterFresnel(float cosTheta) {
    float v = 1.-clamp(cosTheta,0.,1.);
    float v2 = v*v;
    return .02037+.97963*v2*v2*v;
  }
  float campusWaterBorder(vec2 uv, float margin) {
    vec2 edge = min(uv, 1.-uv);
    return smoothstep(0., margin, min(edge.x,edge.y));
  }
`

export const groundWater = /* glsl */ `
  ${groundPattern}
  ${waterOptics}
  // 砖缝吸水阈值与积水阈值独立。只在水线处按屏幕足迹做抗锯齿。
  vec2 campusWaterBands(vec2 level, vec4 bands, float aa) {
    float width = max(aa, .00001);
    return smoothstep(bands.xz-vec2(0.,width), bands.yw+vec2(0.,width), level);
  }
  vec2 campusWaterBands(float level, vec4 bands, float aa) {
    return campusWaterBands(vec2(level), bands, aa);
  }
  // 返回 xy 水面斜率、z 有符号波高。每次落点改变，整圈在跨出格子前消失。
  // 像素覆盖宽度已在调用方的连续控制流中计算，细环先展宽再淡出。
  vec3 campusRainRing(vec2 xz, float seconds, float pixelSize) {
    if (pixelSize>=.065) return vec3(0.);
    vec2 tile = xz*2.9;
    vec2 cell = floor(tile);
    float phase = seconds*1.48 + campusGroundHash(cell);
    vec2 seed = cell+floor(phase);
    vec2 center = .36+.28*vec2(campusGroundHash(seed+.71), campusGroundHash(seed+3.6));
    vec2 offset = fract(tile)-center;
    float radius = length(offset), age = fract(phase);
    float band = (radius-age*.35)/(.023+pixelSize);
    float pulse = sin(2.2*band)*exp(-band*band*.65)*(1.-age)*smoothstep(0.,.06,age);
    pulse *= (1.-smoothstep(.29,.36,radius))*(1.-smoothstep(.015,.065,pixelSize));
    return vec3(offset/max(.001,radius),1.)*pulse;
  }
`

export const groundSnow = /* glsl */ `
  // 阈值依次为开始积雪、覆盖完整、薄雪时的额外门槛。积雪量为零时高草也不能发白。
  float campusSnowCover(float amount, float retention, float exposure, vec3 threshold) {
    float depth = retention-threshold.z*(1.-amount);
    return smoothstep(threshold.x, threshold.y, depth)*amount*exposure;
  }
  // 潮线沿半覆盖处出现，向完整雪面、干地和檐下自然衰减，不额外采样贴图。
  vec3 campusSnowSurface(vec3 base, vec3 snow, float cover, float amount, float exposure) {
    float edge = 4.*cover*(1.-cover);
    float film = edge*exposure*(.19-.14*amount);
    return mix(base*(1.-film),snow,cover);
  }
`

// 取透视相机四角中朝下最多的一条射线。向上看不到地面时，连镜像取景也不必做。
// depth 与片元的视空间深度同单位，偏轴留影、镜头横滚时不能只用俯仰角和垂直视场。
export function lowestVisibleHeight(lens, depth = lens.far) {
  lens.updateWorldMatrix(true, false)
  const basis = lens.matrixWorld.elements
  const rightY = basis[1], upY = basis[5], backY = basis[9]
  const m = lens.projectionMatrix.elements
  const slope = (m[8]*rightY - Math.abs(rightY)) / m[0] +
    (m[9]*upY - Math.abs(upY)) / m[5] - backY
  return basis[13] + Math.min(0, slope) * Math.min(depth, lens.far)
}

// 移动距离按眼睛离镜面的高度缩放。光滑室内地面保留更细的位移精度。
export function groundMirrorReach(height, indoors = false, fast = false, zoom = 1) {
  if (indoors) return Math.min(.155, height * .082)
  const reach = Math.min(.205, height * .124)
  if (!fast) return reach
  // 流畅档的低分辨率水膜在正常步行时可复用约 27 厘米。低头贴近水面
  // 或放大观察时，平滑收回额外距离，避免把刚露出的边缘拉长。
  const extra = Math.max(0, Math.min(1, (height - 1) * 2, (1.5 - zoom) * 4))
  return reach * (1 + .32 * extra)
}

// 每套反射颜色与深度单独保存。同一水平面的水膜和地砖可共享一套。
export function createGroundProjection(T) {
  const uniforms = {
    floorUV: { value: new T.Matrix4() },
    reflectedDepth: { value: null },
    depthRow: { value: new T.Vector4() },
    eyeDelta: { value: new T.Vector4() },
  }
  function cacheDepth(camera, depth) {
    // 斜裁剪改变了投影的第三行，以逆矩阵还原镜像深度。
    const m = camera.projectionMatrixInverse.elements
    uniforms.depthRow.value.set(m[3], m[7], m[11], m[15])
    uniforms.reflectedDepth.value = depth
  }
  function moveReflection(previous, current) {
    // 镜像的竖向位移与真实相机相反。齐次坐标 w 为 0，只变换向量。
    uniforms.eyeDelta.value.set(previous.x - current.x, current.y - previous.y, previous.z - current.z, 0)
      .applyMatrix4(uniforms.floorUV.value)
  }
  return { uniforms, cacheDepth, moveReflection }
}

// 第一次沿当前视线找远处的点。根据反射物的深度，把近处的取样位置拉回到砖面。
// 只有视点平移才发生深度查询，原地环视时直接使用世界坐标。
export const reflectedUV = /* glsl */ `
  uniform mat4 floorUV;
  uniform vec4 depthRow,eyeDelta;
  uniform sampler2D reflectedDepth;
  vec2 groundProjection(vec3 point){
    vec4 q=floorUV*vec4(point,1.);
    if(dot(eyeDelta.xyw,eyeDelta.xyw)>.000001){
      vec4 farPoint=q+eyeDelta;
      vec2 ndc=farPoint.xy/max(.001,farPoint.w);
      float depth=textureLod(reflectedDepth,.5+.5*ndc,0.).r;
      float invW=dot(depthRow,vec4(ndc,depth*2.-1.,1.));
      float fraction=clamp(1.-farPoint.w*invW,0.,1.);
      q+=eyeDelta*fraction;
    }
    return .5+.5*q.xy/max(.001,q.w);
  }
`

// 同一水平的水坑共享取景。雨中涟漪仍逐帧更新，背景只需跟随风和天色重拍。
// 场地先排除干地和看不到地面的房间；相机覆盖不足或跨越高度、天气时由平面镜像自行失效。
export function createGroundReflection(T, clock, small, mapping = createGroundProjection(T)) {
  const target = new T.WebGLRenderTarget(1, 1, {
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
    colorSpace: T.SRGBColorSpace,
  })
  target.depthTexture = new T.DepthTexture(1, 1, T.UnsignedIntType)
  const mirror = createPlanarMirror(T, target)
  const { uniforms } = mapping
  const current = new T.Vector3()
  function invalidate() {
    mirror.invalidate()
    uniforms.reflectedDepth.value = null
  }
  const fast = readQuality() === 'performance'
  const limit = fast ? (small ? 384 : 560) : 960
  const fraction = fast ? (small ? .28 : .36) : (small ? .34 : .49)
  const windStep = fast ? .6 : small ? .48 : .32
  const margin = 1.12
  let lastWind, lastBeam, lastLamp, lastHour
  function capture(lens, size, { changed, phase, lamp, instant, level = 0, budget }, draw) {
    const lowest = lowestVisibleHeight(lens)
    const height = current.setFromMatrixPosition(lens.matrixWorld).y - level
    if (height <= 0 || lowest > level) {
      invalidate()
      return null
    }
    const wind = clock.uniforms.campusWind.value
    if (changed || instant || lamp !== lastLamp || Math.abs(clock.hour-lastHour) > .05 ||
        Math.abs(clock.beam-lastBeam) > .02 || Math.abs(wind-lastWind) > windStep)
      mirror.invalidate()
    // 取景余量计入纹理预算，停下转头时不需要重复绘制完整场景。
    const scale = Math.min(fraction, limit / Math.max(size.x, size.y))
    // 在缓存覆盖内按上次的镜像深度重投影。接近地面时缩短复用距离，
    // 避免把新露出的墙脚、台阶边缘拉成长条。
    const image = mirror.capture(lens, {
      axis: 'y', side: 1, position: level, cut: level + .012, state: phase,
      width: Math.max(1, Math.round(size.x * scale)) / margin,
      height: Math.max(1, Math.round(size.y * scale)) / margin, margin,
      reach: groundMirrorReach(height, false, fast, lens.zoom), budget,
    }, (camera, buffer) => {
      // 同一套地材也会出现在反射相机中，取景期间解除本目标的深度采样。
      uniforms.reflectedDepth.value = null
      draw(camera, buffer)
      lastWind = wind
      lastBeam = clock.beam
      lastLamp = lamp
      lastHour = clock.hour
    })
    if (!image) {
      invalidate()
      return null
    }
    uniforms.floorUV.value.copy(mirror.projection)
    mapping.cacheDepth(mirror.camera, target.depthTexture)
    mapping.moveReflection(mirror.eye, current)
    return image
  }
  return {
    capture, projection: uniforms.floorUV.value, uniforms, invalidate,
    dispose() { invalidate(); mirror.dispose() },
  }
}
