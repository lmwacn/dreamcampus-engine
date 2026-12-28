import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const skip = process.env.DREAMCAMPUS_BROWSER_TEST !== '1'

async function testPage(t) {
  const browser = await chromium.launch({ channel:'chrome', args:['--enable-unsafe-swiftshader'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  // 独立测试域只提供对应模块，不请求外部网络。
  await page.route('**/*', async route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/') return route.fulfill({ contentType:'text/html', body:'<canvas></canvas>' })
    const three = /^\/three\.(?:module|core)\.js$/.test(pathname)
    if (!three && !/^\/(?:optics|quality|focus|screenPass|depth|finishes)\.js$/.test(pathname)) return route.abort()
    const file = new URL((three ? '../node_modules/three/build' : '../src') + pathname, import.meta.url)
    return route.fulfill({ contentType:'text/javascript', path:fileURLToPath(file) })
  })
  await page.goto('http://optics.test/')
  return { page, errors }
}

// 使用 Three 的实际颜色附件和编译后的 GLSL。对同一矩形光源连续拍摄，
// 分开比较水平尾光、垂直边界、测光通道以及快门结束后的第一幅漫游画面。
test('仅留影横向延展强光，四类输入均能恢复原画面与测光', { skip }, async t => {
  const { page, errors } = await testPage(t)
  const signals = await page.evaluate(async () => {
    const T = await import('/three.module.js')
    const { screenPass, createHighlights } = await import('/optics.js')
    const { renderBudget, sceneBuffer } = await import('/quality.js')
    const canvas = document.querySelector('canvas')
    const renderer = new T.WebGLRenderer({ canvas })
    const w = 128, h = 72
    renderer.setSize(w * 4, h * 4)
    const lamp = screenPass(T, {
      uniforms:{ power:{ value:1 } },
      fragmentShader:`
        varying vec2 st;uniform float power;
        void main(){
          vec2 dist=abs(st-.5)*vec2(128.,72.);
          gl_FragColor=vec4(vec3(max(dist.x,dist.y)<3.?power:.025),1.);
        }`,
    })
    const copy = screenPass(T, {
      uniforms:{ inputMap:{ value:null } },
      fragmentShader:`
        varying vec2 st;uniform sampler2D inputMap;
        void main(){gl_FragColor=texture2D(inputMap,st);}`,
    })
    const buffer = new T.WebGLRenderTarget(w,h,{ depthBuffer:false })
    const budget = renderBudget(false, { samples:0 })
    const signals = []
    for (const mode of ['hdr', 'ldr', 'window', 'metered', 'meteredHDR']) {
      const { target, hdr } = sceneBuffer(T, renderer, budget, { floating:mode === 'hdr' || mode === 'meteredHDR' })
      target.setSize(w * 4,h * 4)
      renderer.setRenderTarget(target)
      lamp.material.uniforms.power.value = hdr ? 5 : 1
      lamp.render(renderer)
      const glow = createHighlights(T,renderer,target,budget,{
        mode: mode === 'meteredHDR' ? 'metered' : mode, clip:{value:new T.Vector2(10,1/300)}, interior:{value:1}, gain:{value:3},
      })
      if (glow.texture.type !== target.texture.type) throw Error('亮部和场景的测光精度不一致')
      copy.material.uniforms.inputMap.value = glow.texture
      function read(photo) {
        glow.draw(w * 4, h * 4, photo)
        renderer.setRenderTarget(buffer)
        copy.render(renderer)
        const pixels = new Uint8Array(w * h * 4)
        renderer.readRenderTargetPixels(buffer,0,0,w,h,pixels)
        return pixels
      }
      canvas.dataset.lens = 'natural'
      const plain = read(true)
      canvas.dataset.lens = 'cinema'
      const photo = read(true), after = read(false)
      let tail = 0, vertical = 0, alpha = 0, drift = 0
      for (let i=0; i<plain.length; i++) {
        const delta = Math.abs(photo[i] - plain[i])
        drift = Math.max(drift, Math.abs(after[i] - plain[i]))
        if (i % 4 === 3) { alpha = Math.max(alpha, delta); continue }
        const x = Math.abs((i >> 2) % w + .5 - w / 2), y = Math.abs(Math.floor((i >> 2) / w) + .5 - h / 2)
        if (x > 10 && y < 3) tail = Math.max(tail, delta)
        if (y > 10 && x < 3) vertical = Math.max(vertical, delta)
      }
      signals.push({ mode, hdr, tail, vertical, alpha, drift, error:renderer.getContext().getError() })
      glow.dispose()
      target.dispose()
    }
    buffer.dispose()
    copy.dispose()
    lamp.dispose()
    renderer.dispose()
    return signals
  })
  assert.deepEqual(errors, [])
  for (const s of signals) {
    const result = JSON.stringify(s)
    assert.equal(s.error, 0, result)
    assert.equal(s.alpha, 0, result)
    assert.equal(s.drift, 0, result)
    // 不支持半浮点的驱动无法生成超过白点的输入，仍须验证无残留。
    if (s.mode !== 'hdr' || s.hdr) assert.ok(s.tail > 1 && s.tail > 3 * s.vertical, result)
  }
})

test('六种材质的毫米纹理在近处可辨，远距离斜视横移不闪动', { skip }, async t => {
  const { page, errors } = await testPage(t)
  const signals = await page.evaluate(async () => {
    const T = await import('/three.module.js')
    const { bindFinish, finishPresets } = await import('/finishes.js')
    const renderer = new T.WebGLRenderer({ canvas:document.querySelector('canvas') })
    const target = new T.WebGLRenderTarget(512,512)
    renderer.setRenderTarget(target)
    const camera = new T.PerspectiveCamera(53,1,.05,200)
    const scene = new T.Scene()
    // 只给恒定环境光，保证像素变化来自表面纹理，不混入灯光、反射和移动阴影。
    scene.add(new T.AmbientLight(0xffffff, Math.PI))
    const block = new T.Mesh(new T.BoxGeometry(), null)
    block.scale.set(100,100,.04)
    block.rotation.y = .48
    scene.add(block)
    function read(x,z) {
      camera.position.set(x,0,z)
      renderer.render(scene,camera)
      const bytes = new Uint8Array(160*80*4)
      renderer.readRenderTargetPixels(target,176,216,160,80,bytes)
      return bytes.filter((_,i) => i%4===1)
    }
    const signals = []
    for (const kind of Object.keys(finishPresets)) {
      for (const Material of [T.MeshStandardMaterial,T.MeshLambertMaterial,T.MeshPhongMaterial]) {
        const boxEdges = Material !== T.MeshLambertMaterial
        block.material = bindFinish(new Material({color:0xbcbcbc}),kind,{boxEdges})
        const delta = []
        for (const metres of [.5,3,15,50]) {
          const a = read(0,metres), b = read(.043,metres)
          let sum = 0
          for (let i=0;i<a.length;i++) sum += Math.abs(a[i]-b[i])
          delta.push(sum/a.length)
        }
        signals.push({ kind, material:block.material.type, delta, error:renderer.getContext().getError() })
        block.material.dispose()
      }
    }
    block.geometry.dispose()
    target.dispose()
    renderer.dispose()
    return signals
  })
  assert.deepEqual(errors, [])
  assert.equal(signals.length, 18)
  for (const s of signals) {
    const detail = JSON.stringify(s)
    assert.equal(s.error, 0, detail)
    assert.ok(s.delta[0] > .15, detail)
    assert.ok(s.delta[1] < s.delta[0], detail)
    assert.ok(s.delta[2] < .05 && s.delta[3] < .05, detail)
  }
})

test('双通道扫描图的精度、朝向和重复寻址与原始灰度纹理一致', { skip }, async t => {
  const { page, errors } = await testPage(t)
  const result = await page.evaluate(async () => {
    const T = await import('/three.module.js')
    const { packSurfaceChannels } = await import('/finishes.js')
    const source = values => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 2
      const ctx = canvas.getContext('2d')
      const pixels = new Uint8ClampedArray(values.flatMap(v => [v, v, v, 255]))
      ctx.putImageData(new ImageData(pixels, 2, 2), 0, 0)
      return canvas
    }
    const red = source([1, 2, 3, 4]), green = source([249, 17, 99, 7])
    const tex = packSurfaceChannels(T, red, green)
    const result = {
      pixels:Array.from(tex.image.data),
      mode:tex.format === T.RGFormat && !tex.flipY && tex.generateMipmaps &&
        tex.minFilter === T.LinearMipmapLinearFilter && tex.magFilter === T.LinearFilter &&
        tex.wrapS === T.RepeatWrapping && tex.wrapT === T.RepeatWrapping && tex.colorSpace === T.NoColorSpace,
      rejected:false,
    }
    tex.dispose()
    green.width = 3
    try { packSurfaceChannels(T, red, green) } catch (e) { result.rejected = e instanceof RangeError }
    return result
  })
  assert.deepEqual(result, { pixels:[3, 99, 4, 7, 1, 249, 2, 17], mode:true, rejected:true })
  assert.deepEqual(errors, [])
})
