import { createPhotometry } from './photometry.js'
import { createContactSun, surfaceLighting, toneCurve } from './screenLight.js'
import { createHighlights, screenPass } from './optics.js'
import { renderBudget, sceneBuffer } from './quality.js'

// 深度加权上采样，避免窗框和黑板的轮廓渗进远处亮面。保留只出现一次的显示变换。
const develop = resolve => resolve + /* glsl */ `
  ${toneCurve}
  uniform sampler2D bloom;
  uniform float clearDay;
  void main(){
    float z=distanceAt(st);
    vec3 c=texture2D(source,st).rgb;
    if(z<110.){
      vec4 light;
      vec2 occ=campusResolveLight(z,light);
      float factor=dot(occ,vec2(2.18,2.26));
      c*=1.-min(.77,factor/(1.+.43*factor))*(1.-smoothstep(65.,110.,z));
      if(z<27.)c=indirectLight(c,light,0.);
    }
    c=campusDayFill(c,clearDay*(1.-smoothstep(75.,145.,z)));
    c+=texture2D(bloom,st).rgb*.065;
    gl_FragColor=vec4(campusPeak(c*cameraLight(),.62,.32),1.);
    #include <colorspace_fragment>
  }
`

// 新校园的完整默认管线。多校区和室内有专属光照场的学校可直接组装上述同一组通道。
export function createCampusRenderer(T, renderer, { small = false, budget = renderBudget(small) } = {}) {
  const { target, hdr } = sceneBuffer(T, renderer, budget, { floating: !small })
  const shading = new T.WebGLRenderTarget(1, 1, {
    count: 2, depthBuffer: false, minFilter: T.NearestFilter, magFilter: T.NearestFilter,
  })
  const glow = createHighlights(T, renderer, target, budget, { mode: hdr ? 'hdr' : 'ldr' })
  const response = createPhotometry(T, renderer, small)
  const contactSun = createContactSun(T)
  const uniforms = {
    campusSunView: contactSun,
    ...response.uniforms,
    depths: { value: target.depthTexture }, source: { value: target.texture },
    shade: { value: shading.texture }, localLightMap: { value: shading.textures[1] },
    bloom: { value: glow.texture }, clearDay: { value: 0 },
    pixel: { value: new T.Vector2() }, clip: { value: new T.Vector2() },
    slope: { value: new T.Vector2() }, size: { value: new T.Vector2() },
  }
  const lighting = surfaceLighting(budget.taps, { wide: budget.quality === 'high' && !small })
  const gather = screenPass(T, { uniforms, fragmentShader: lighting.gather })
  const finish = screenPass(T, { uniforms, fragmentShader: develop(lighting.resolve) })
  const dimensions = new T.Vector2()
  function render(scene, camera, clock, instant = false, cloud = 0) {
    const { x: width, y: height } = renderer.getDrawingBufferSize(dimensions)
    if (!width || !height) return
    target.setSize(width, height)
    const scale = budget.shadingScale(width, height)
    shading.setSize(Math.ceil(width * scale), Math.ceil(height * scale))
    uniforms.clearDay.value = clock.daylight * (1 - cloud)
    uniforms.pixel.value.set(1 / width, 1 / height)
    uniforms.clip.value.set(1 / camera.near, 1 / camera.far)
    uniforms.slope.value.set(1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5])
    uniforms.size.value.set(shading.width, shading.height)
    try {
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
      contactSun.update(camera, clock, cloud)
      response.begin(camera, target, {
        key: scene, hour: clock.hour, day: clock.daylight, sky: clock, cloud, instant, grey: -2.92, response: .79,
      })
      renderer.setRenderTarget(shading)
      gather.render(renderer)
      glow.draw(width, height)
      renderer.setRenderTarget(instant ? null : response.frame)
      finish.render(renderer)
      if (!instant) response.present()
    } finally {
      renderer.setRenderTarget(null)
    }
  }
  function dispose() {
    for (const item of [gather, finish, glow, response, shading, target]) item.dispose()
  }
  return { render, reset: response.reset, dispose }
}

// 分档只看离包围盒的米数。前后各留 20 厘米，让脚步和镜头晃动不反复切换整排窗框。
// 每个镜头独立保存，镜面、主画面互不影响。变焦和像素预算仍由调用方即时换算。
export function createDetailDistance() {
  const views = new WeakMap()
  return (camera, bounds) => {
    let distances = views.get(camera)
    if (!distances) views.set(camera, distances = new WeakMap())
    const distance = bounds.distanceToPoint(camera.position)
    const previous = distances.get(bounds)
    // 跨机位直接使用实际值。连续移动时只滞后一个固定距离，不做逐帧插值。
    const value = previous === undefined || Math.abs(distance-previous) > 1.5
      ? distance : Math.max(distance-.2, Math.min(distance+.2, previous))
    if (value !== previous) distances.set(bounds, value)
    return value
  }
}

// 只登记世界包围盒已知、没有子物体的静态批次。主相机和镜像的可见性各算一次，
// 阴影贴图更新时保留画面外的投影物。可选回调只裁掉排在末尾的细节，不能增加绘制量。
export function createBatchPass(T, batches, countForView) {
  const frustum = new T.Frustum(), view = new T.Matrix4(), eye = new T.Vector3()
  const hidden = [], shortened = [], counts = []
  return (renderer, scene, camera, scale, accepts) => {
    const shadow = renderer.shadowMap
    if (shadow.needsUpdate || (shadow.enabled && shadow.autoUpdate)) return renderer.render(scene, camera)
    camera.updateWorldMatrix(true, false)
    eye.setFromMatrixPosition(camera.matrixWorld)
    frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    try {
      for (const item of batches) {
        const { obj, bounds } = item
        if (!obj.visible || !obj.frustumCulled || obj.children.length) continue
        let count = 0
        if (frustum.intersectsBox(bounds) && (!accepts || accepts(bounds))) {
          if (scale === undefined) continue
          count = countForView(item, eye, scale)
          if (count === null) continue
          if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('无效的批次绘制数量')
        }
        if (!count) {
          obj.visible = false
          hidden.push(obj)
          continue
        }
        const range = obj.isInstancedMesh ? obj : obj.geometry.drawRange
        if (count >= range.count) continue
        shortened.push(range)
        counts.push(range.count)
        range.count = count
      }
      renderer.render(scene, camera)
    } finally {
      for (const obj of hidden) obj.visible = true
      for (let i = 0; i < shortened.length; i++) shortened[i].count = counts[i]
      hidden.length = shortened.length = counts.length = 0
    }
  }
}
