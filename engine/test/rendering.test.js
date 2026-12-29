import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { bindQuality, createEnvironmentFilter, readQuality, renderBudget, resumeQualityClock, sceneBuffer, waitForGraphics } from '../src/quality.js'
import { createHighlights, createFocus } from '../src/optics.js'
import { cameraWhite } from '../src/photometry.js'
import { createContactSun, screenLight, surfaceLighting } from '../src/screenLight.js'
import { createBatchPass, createCampusRenderer, createDetailDistance } from '../src/rendering.js'

test('载入中反复回收图形上下文时，恢复前不查询采样格式', async () => {
  let lost = false, ready = false
  const domElement = new EventTarget()
  const renderer = { domElement, getContext: () => ({ isContextLost: () => lost }) }
  await waitForGraphics(renderer)
  lost = true
  const loading = waitForGraphics(renderer).then(() => { ready = true })
  await Promise.resolve()
  assert.equal(ready, false)
  domElement.dispatchEvent(new Event('webglcontextrestored'))
  await Promise.resolve()
  assert.equal(ready, false)
  lost = false
  domElement.dispatchEvent(new Event('webglcontextrestored'))
  await loading
  assert.equal(ready, true)
})

test('预算同时约束像素总数、DPR、抗锯齿、遮蔽采样和泛光尺寸', () => {
  assert.equal(readQuality(''), 'natural')
  assert.equal(readQuality('?season=winter&quality=high'), 'high')
  for (const invalid of ['ultra', '', 'constructor', '__proto__'])
    assert.throws(() => readQuality('?quality=' + invalid), RangeError)
  for (const small of [true, false]) {
    const [fast, normal, high] = ['performance', 'natural', 'high'].map(quality => renderBudget(small, { quality }))
    const dpr = b => b.pixelRatio(1920,1080,3)
    assert.ok(dpr(fast) < dpr(normal) && dpr(normal) < dpr(high))
    assert.ok(fast.samples === 0 && normal.samples > 0 && high.samples >= normal.samples)
    for (const [width, height] of [[960,540], [1920,1080], [1080,1920], [3840,2160]]) {
      const scale = b => b.shadingScale(width,height)
      assert.ok(scale(fast) < scale(normal) && scale(normal) <= scale(high))
      assert.ok(width*height*scale(normal)**2 <= (small ? 800*450 : 1024*576) + .001)
    }
    assert.ok(fast.mirrorScale < normal.mirrorScale && normal.mirrorScale <= high.mirrorScale)
    assert.ok(fast.taps <= normal.taps && normal.taps <= high.taps)
    assert.ok(fast.bloomHeight < normal.bloomHeight && normal.bloomHeight <= high.bloomHeight)
    for (const b of [fast, normal, high]) {
      assert.equal(b.pixelRatio(500,500,.8),.8)
      assert.doesNotThrow(() => screenLight(b.taps))
    }
  }
  const large = renderBudget(false, { pixels: 2860000, dpr: 1.65 })
  assert.equal(large.shadingScale(1920,1080), .5)
  const detailed = renderBudget(false,{ scale:.63, taps:24 })
  assert.equal(detailed.shadingScale(960,540), .63)
  assert.equal(detailed.shadingScale(1920,1080), 1024/1920)
  assert.equal(large.pixelRatio(780,540,3),1.65)
  assert.ok(Math.abs(large.pixelRatio(2048,1536,3) ** 2 * 2048 * 1536 - 2860000) < .01)
  for (const n of [0, 3, 5, 34, Infinity]) assert.throws(() => screenLight(n), RangeError)
})

test('共用遮蔽和反弹使用相同的对数深度，四点与九点重建各自限制采样范围', () => {
  const fast = surfaceLighting(10)
  const full = surfaceLighting(16, { far:125, radius:3.3, spread:.077, extent:88, wide:true })
  for (const { gather, resolve } of [fast, full]) {
    assert.ok(gather.includes('(log2(z)+4.)/12.') && resolve.includes('(log2(z)+4.)/12.'))
    assert.ok(gather.includes('floor(encoded)/255.,fract(encoded)'))
    assert.ok(resolve.includes('dot(a.gb,vec2(1.,1./255.))'))
    assert.ok(resolve.includes('if(z<27.)lightField+='))
  }
  assert.ok(fast.resolve.includes('const int start=0;'))
  assert.ok(full.resolve.includes('const int start=-1;'))
  for (const params of [{ far:257 },{ radius:0 },{ spread:NaN },{ extent:3 },{ wide:'yes' }])
    assert.throws(() => surfaceLighting(16,params), RangeError)
})

test('切档需显式应用，重载保留独立机位、时刻、季节和校内参数，摄影可单独取消', () => {
  const menu = { options: [], add(v) { this.options.push(v) } }
  const apply = { hidden: true }, cinema = {}
  const options = {}, ev = { add() {} }, focus = { add() {} }
  const nodes = { '[data-quality-menu]': menu, '[data-quality-apply]': apply, '[data-cinema]': cinema,
    '[data-photo-options]':options, '[data-photo-ev]':ev, '[data-photo-focus]':focus }
  let result
  const location = {
    href: 'file:///class.html?spot=main&lens=cinema&time=day#view/56', search: '?spot=main&lens=cinema&time=day',
    assign(value) { result = new URL(value) },
  }
  const win = { location, Option: class { constructor(text,value) { this.text = text; this.value = value } } }
  const canvas = { ownerDocument: { defaultView: win }, dataset: {} }
  const clock = { text:'15:12', playing:false }
  bindQuality(canvas, { querySelector: selector => nodes[selector] }, clock,
    () => ({ condition:'rain', season:'spring' }))
  assert.equal(menu.options.length, 3)
  assert.equal(menu.value, 'natural')
  assert.equal(canvas.dataset.lens, 'cinema')
  assert.equal(options.hidden, false)
  ev.value = '0.5'
  focus.value = '1.2'
  ev.onchange()
  assert.equal(canvas.dataset.photoEV, '0.5')
  assert.equal(canvas.dataset.photoFocus, '1.2')
  cinema.checked = false
  cinema.onchange()
  assert.equal(canvas.dataset.lens, 'natural')
  assert.equal(options.hidden, true)
  menu.value = 'performance'
  menu.onchange()
  assert.equal(result, undefined)
  assert.equal(apply.hidden, false)
  assert.equal(canvas.dataset.quality, 'natural')
  menu.value = 'natural'
  menu.onchange()
  assert.equal(apply.hidden, true)
  menu.value = 'high'
  menu.onchange()
  apply.onclick()
  assert.equal(result.hash, '#view/56')
  assert.deepEqual(Object.fromEntries(result.searchParams), { spot:'main', time:'15:12', quality:'high', condition:'rain', season:'spring' })
  assert.equal(resumeQualityClock(clock, win), false)
  clock.playing = true
  clock.text = '20:38'
  apply.onclick()
  assert.equal(result.searchParams.get('time'), '20:38')
  const next = { playing:false }
  win.location = result
  win.history = { state:17, replaceState(state, title, url) { assert.equal(state,17); win.location = url } }
  assert.equal(resumeQualityClock(next, win), true)
  assert.equal(next.playing, true)
  assert.equal(win.location.hash, '#view/56')
  assert.equal(win.location.searchParams.has('time'), false)
  assert.equal(win.location.searchParams.has('resumeCycle'), false)
  assert.equal(resumeQualityClock(next, win), false)
  nodes['[data-cycle-mode="auto"][aria-pressed="true"]'] = {}
  win.location = location
  apply.onclick()
  win.location = result
  assert.equal(resumeQualityClock(next, win), 'seasons')
  assert.equal(win.location.searchParams.has('resumeCycle'), false)
})

function recorder({ floating = true, counts = [4], depthCounts = counts } = {}) {
  const calls = [], formats = []
  const gl = {
    RENDERBUFFER: 1, SAMPLES: 2, RGBA16F: 3, RGBA8: 4, SRGB8_ALPHA8: 5, DEPTH_COMPONENT24: 6,
    getInternalformatParameter(kind, format, name) {
      assert.equal(kind, this.RENDERBUFFER)
      assert.equal(name, this.SAMPLES)
      formats.push(format)
      return new Int32Array(format === this.DEPTH_COMPONENT24 ? depthCounts : counts)
    },
  }
  return {
    domElement: { width: 1237, height: 721, dataset: { lens: 'cinema', photoEV:'0', photoFocus:'auto' } },
    calls, formats, gl, target: null,
    capabilities: { maxSamples: 4 },
    extensions: { has(name) { return floating && name === 'EXT_color_buffer_float' } },
    getContext: () => gl,
    setRenderTarget(value) { this.target = value },
    getRenderTarget() { return this.target },
    getDrawingBufferSize(out) { return out.set(this.domElement.width, this.domElement.height) },
    render(node) {
      const { target } = this
      const u = node.material?.uniforms ?? {}
      for (const entry of Object.values(u)) {
        const value = entry?.value
        if (target && value?.isTexture && node.material.fragmentShader.includes('uniform sampler2D image;'))
          assert.ok(!target.textures.includes(value), '亮部滤波不可同时读写同一纹理')
      }
      calls.push({ node, target, streak:u.streak?.value, axis:u.axis?.value.clone(), feedback:u.feedback?.value })
    },
  }
}

test('多重采样查询匹配实际颜色格式。无浮点、无多采样与流畅档均能显式创建', () => {
  const budget = renderBudget(false)
  for (const [floating, linear] of [[true,false],[false,false],[false,true]]) {
    const r = recorder({ floating, counts: [2] })
    const { target, hdr } = sceneBuffer(T, r, budget, { linearBytes: linear })
    assert.equal(hdr, floating)
    assert.deepEqual(r.formats, [floating ? r.gl.RGBA16F : linear ? r.gl.RGBA8 : r.gl.SRGB8_ALPHA8, r.gl.DEPTH_COMPONENT24])
    assert.equal(target.texture.colorSpace, floating || linear ? T.LinearSRGBColorSpace : T.SRGBColorSpace)
    assert.equal(target.samples, 2)
    assert.ok(target.depthTexture.isDepthTexture)
    target.dispose()
  }
  assert.equal(sceneBuffer(T, recorder({ counts: [] }), budget).target.samples, 0)
  assert.equal(sceneBuffer(T, recorder({ counts:[2,4], depthCounts:[2] }), budget).target.samples, 2)
  assert.equal(sceneBuffer(T, recorder({ counts:[4], depthCounts:[2] }), budget).target.samples, 0)
  assert.equal(sceneBuffer(T, recorder({ counts:[4] }), renderBudget(true)).target.samples, 0)
  const r = recorder()
  assert.equal(sceneBuffer(T, r, renderBudget(false, { quality:'performance' })).target.samples, 0)
  assert.deepEqual(r.formats, [])
})

test('环境光预过滤按驱动能力选择两张相同格式的附件，切换天空与室内探针尺寸也生效', () => {
  for (const supported of ['EXT_color_buffer_float', 'EXT_color_buffer_half_float', null]) {
    const renderer = { compile() {}, extensions:{ has: name => name === supported } }
    const generator = createEnvironmentFilter(T,renderer)
    for (const size of [128, 64, 64, 128]) {
      generator._setSize(size)
      const target = generator._allocateTargets()
      const type = supported ? T.HalfFloatType : T.UnsignedByteType
      assert.equal(target.texture.type, type)
      assert.equal(generator._pingPongRenderTarget.texture.type, type)
      assert.equal(target.texture.mapping, T.CubeUVReflectionMapping)
      target.dispose()
    }
    generator.dispose()
  }
})

test('白平衡依赖太阳与云量，保持中性灰亮度，不从砖墙、植被颜色推断', () => {
  const white = new T.Vector3()
  for (const [daylight, warm, blueHour, cloud] of [[1,0,0,0],[1,1,0,0],[1,0,0,1],[0,0,1,1],[0,0,0,0]]) {
    cameraWhite(white, { daylight, warm, blueHour }, cloud)
    assert.ok(Math.abs(white.dot(new T.Vector3(.2126,.7152,.0722)) - 1) < 1e-9)
    if (warm) assert.ok(white.x < 1 && white.z > 1)
    if (blueHour || daylight && cloud) assert.ok(white.x > 1 && white.z < 1)
    if (!warm && !cloud) assert.deepEqual(white.toArray(), [1,1,1])
  }
})

test('四种亮部输入各走一次提取与两次滤波，拍照光带只在横轴生效，纵轴和漫游保持原样', () => {
  const r = recorder(), budget = renderBudget(false)
  const { target } = sceneBuffer(T, r, budget)
  for (const mode of ['window','hdr','ldr','metered']) {
    const glow = createHighlights(T,r,target,budget,{
      mode, clip:{ value:new T.Vector2() }, interior:{ value:1 }, gain:{ value:2 },
    })
    assert.equal(glow.texture.type, target.texture.type)
    assert.equal(glow.texture.generateMipmaps, mode === 'metered')
    for (const photo of [false,true,false]) {
      r.calls.length = 0
      glow.draw(1920,1080,photo)
      assert.equal(r.calls.length,3)
      const [a,x,y] = r.calls
      assert.equal(a.target.texture,glow.texture)
      assert.notEqual(a.target,x.target)
      assert.equal(a.target,y.target)
      assert.equal(a.target.height,budget.bloomHeight)
      assert.equal(x.axis.y,0)
      assert.equal(y.axis.x,0)
      assert.equal(x.streak > 0, photo)
      assert.equal(y.streak,0)
    }
    glow.dispose()
  }
  assert.throws(() => createHighlights(T,r,target,budget,{mode:'metered'}),TypeError)
  assert.throws(() => createHighlights(T,r,target,budget,{mode:'other'}),RangeError)
})

test('普通漫游无离焦附件，留影复用目标，显示编码照片直接读入，恢复后不混入上一帧', () => {
  const r = recorder(), camera = new T.PerspectiveCamera(53,1.7,.1,300)
  const uniforms = { depths:{value:null}, clip:{value:new T.Vector2()}, pixel:{value:new T.Vector2()} }
  const expose = createFocus(T,r,uniforms,false)
  const painted = []
  const composite = { render(renderer) { painted.push(renderer.target) } }
  expose(composite,null,camera)
  assert.deepEqual(painted,[null])
  assert.equal(expose.focus(),null)
  expose(composite,null,camera,true)
  expose(composite,null,camera,true)
  assert.ok(painted[1].isWebGLRenderTarget)
  assert.equal(painted[1],painted[2])
  assert.equal(r.calls.length,2)
  expose(composite,null,camera)
  assert.equal(painted[3],null)
  assert.equal(expose.focus(),null)
  const encoded = createFocus(T,r,uniforms,true,{displayEncoded:true})
  encoded(painted[1],null,camera,true)
  assert.equal(r.calls.at(-1).node.material.uniforms.exposed.value,painted[1].texture)
  assert.equal(r.calls.at(-1).node.material.defines.DISPLAY_ENCODED,true)
  r.domElement.dataset.photoFocus = '0.6'
  encoded(painted[1],null,camera,true)
  assert.deepEqual(encoded.focus(),[.6,3.26*1.58])
  r.domElement.dataset.photoFocus = 'clear'
  encoded(painted[1],null,camera,true)
  assert.equal(encoded.focus(),null)
  encoded.dispose()
  expose.dispose()
})

test('模板单次绘制场景，复用深度，变尺寸及重置不拖影，静帧无需历史合成', () => {
  const r = recorder()
  const camera = new T.PerspectiveCamera(53,1.7,.1,300)
  const scene = new T.Scene()
  const clock = { hour:15, daylight:1, warm:0, blueHour:0, direction:[0,1,0], beam:1 }
  const picture = createCampusRenderer(T,r)
  function draw(instant) {
    r.calls.length = 0
    picture.render(scene,camera,clock,instant)
    assert.equal(r.target,null)
    assert.equal(r.calls.filter(c => c.node === scene).length,1)
    assert.equal(r.calls[0].target.width,r.domElement.width)
    assert.equal(r.calls[2].target.textures.length,2)
    assert.equal(r.calls[2].target.width,Math.ceil(r.domElement.width / 2))
    assert.equal(r.calls.at(-1).target,null)
    return r.calls.find(c => c.feedback !== undefined)?.feedback
  }
  assert.equal(draw(false),0)
  assert.ok(draw(false)>0)
  r.domElement.width=951
  assert.equal(draw(false),0)
  picture.reset()
  assert.equal(draw(false),0)
  assert.equal(draw(true),undefined)
  assert.equal(draw(false),0)
  picture.dispose()
})

test('主相机只筛掉确定在视锥外的整批模型，镜面可进一步裁剪，投影更新仍能看到全部物体', () => {
  const parent = new T.Group(), camera = new T.PerspectiveCamera(60, 1.5, .1, 300)
  parent.position.set(0, 0, 70)
  parent.add(camera)
  const scene = new T.Scene(), mat = new T.MeshLambertMaterial()
  const make = (z, n) => {
    const geometry = new T.BoxGeometry()
    const obj = n ? new T.InstancedMesh(geometry, mat, n) : new T.Mesh(geometry, mat)
    obj.position.z = z
    if (!n) geometry.setDrawRange(0, 36)
    scene.add(obj)
    return { obj, bounds: new T.Box3().setFromObject(obj) }
  }
  const wall = make(49, 4), door = make(61), outside = make(83), hidden = make(43), always = make(104)
  const group = make(103)
  hidden.obj.visible = false
  always.obj.frustumCulled = false
  group.obj.add(new T.Object3D())
  const items = [outside, wall, door, hidden, always, group]
  const state = () => [outside.obj.visible, wall.obj.count, door.obj.geometry.drawRange.count,
    hidden.obj.visible, always.obj.visible, group.obj.visible]
  const all = [true, 4, 36, false, true, true]
  const cull = createBatchPass(T, items, ({ obj }, eye, scale) => {
    assert.equal(eye.z, 70)
    return scale * (obj.isInstancedMesh ? 4 : 12)
  })
  const renderer = { shadowMap: { enabled: true, autoUpdate: false }, render: () => {} }
  for (const [scale, expected] of [[undefined, [false, 4, 36, false, true, true]],
    [.5, [false, 2, 6, false, true, true]]]) {
    renderer.render = () => assert.deepEqual(state(), expected)
    cull(renderer, scene, camera, scale)
    assert.deepEqual(state(), all)
  }
  renderer.render = () => { throw new Error('绘制中断') }
  assert.throws(() => cull(renderer, scene, camera, .5), /绘制中断/)
  assert.deepEqual(state(), all)
  assert.throws(() => cull(renderer, scene, camera, -.5), RangeError)
  assert.deepEqual(state(), all)
  renderer.render = () => assert.deepEqual(state(), all)
  renderer.shadowMap.autoUpdate = true
  cull(renderer, scene, camera, .5)
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.needsUpdate = true
  cull(renderer, scene, camera, .5)
})

test('接触影按校区朝北方向和主眼旋转，阴雨和夜间不叠加，流畅档不增加着色工作', () => {
  const camera = new T.PerspectiveCamera()
  camera.position.set(54, 1.6, -27)
  camera.rotation.y = Math.PI / 2
  camera.updateMatrixWorld()
  const sun = createContactSun(T)
  const sky = { direction: [1, 1, 0], beam: .8 }
  sun.update(camera, sky, .5, Math.PI / 2)
  assert.ok(Math.abs(sun.value.x - Math.SQRT1_2) < 1e-6)
  assert.ok(Math.abs(sun.value.y - Math.SQRT1_2) < 1e-6)
  assert.ok(Math.abs(sun.value.z) < 1e-6)
  assert.equal(sun.value.w, .2)
  sun.update(camera, sky, 1)
  assert.equal(sun.value.w, 0)
  sky.direction[1] = -.6
  sun.update(camera, sky, 0)
  assert.equal(sun.value.w, 0)
  assert.ok(!screenLight(10).includes('campusSunView'))
  assert.ok(screenLight(16).includes('campusSunView'))
})

test('窗框整批分档在边界两侧保持稳定，换机位、镜像和另一栋楼独立计算', () => {
  const range = createDetailDistance()
  const lens = new T.PerspectiveCamera(), mirror = lens.clone()
  const block = new T.Box3(new T.Vector3(-4,0,-5),new T.Vector3(4,12,0))
  const other = block.clone()
  for (const [z,visible] of [[119.97,true],[120.03,true],[120.22,false],[119.97,false],[119.78,true]]) {
    lens.position.set(0,1.65,z)
    mirror.position.set(0,1.65,240-z)
    assert.equal(range(lens,block) <= 120,visible)
    range(mirror,block)
    assert.equal(range(lens,block) <= 120,visible)
    if (z === 120.03) assert.equal(range(lens,other),z)
  }
  lens.position.z = 43
  assert.equal(range(lens,block),43)
})
