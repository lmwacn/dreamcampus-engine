import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { screenLight } from '../src/screenLight.js'

const skip = process.env.DREAMCAMPUS_BROWSER_TEST !== '1'

// 使用确定的透视深度场直接读回引擎的两个片元输出。中心细杆、连续斜面与
// 近邻高度差互相独立，不依赖校园模型、抗锯齿档位或显示器的色彩空间。
test('薄边和斜面使用各自法线，跨层漏色弱于真实接触，三种采样路径保持一致', { skip }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const shaders = [
    screenLight(10, { contact: true, snap: true }),
    screenLight(16),
    screenLight(24, { contact: true, soft: true }),
  ]
  const results = await page.evaluate(fragments => {
    const gl = document.createElement('canvas').getContext('webgl2')
    const texture = (r, g, b) => {
      const tex = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array([r, g, b, 255]))
      return tex
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer())
    const slots = [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]
    for (const slot of slots)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, slot, gl.TEXTURE_2D, texture(0, 0, 0), 0)
    gl.drawBuffers(slots)
    gl.viewport(0, 0, 1, 1)
    texture(207, 42, 13)
    return fragments.map(lighting => {
      const program = gl.createProgram()
      function stage(type, source) {
        const shader = gl.createShader(type)
        gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + source)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader))
        gl.attachShader(program, shader)
      }
      stage(gl.VERTEX_SHADER, `void main() {
        vec2 xy=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
        gl_Position=vec4(xy,0.,1.);
      }`)
      stage(gl.FRAGMENT_SHADER, `
        uniform int mode;
        uniform sampler2D source;
        layout(location=0) out vec4 value;
        const vec2 center=vec2(.5), pixel=vec2(.0005);
        vec3 pointAt(vec2 uv) {
          float z=4.;
          if(mode==1 && abs(uv.x-.5)>.00025)z=9.;
          if(mode==2)z=1./(.25+3.5*(uv.x-.5));
          if((mode==3 || mode==4) && distance(uv,center)>.0001)z-=mode==3?.028:.45;
          if(mode>=5 && uv.x>.5002)z-=.014;
          return vec3(uv*2.-1.,-1.)*z;
        }
        ${lighting}
        void main() {
          localLight=vec4(0.);
          vec3 p=pointAt(center);
          vec3 n=campusNormal(center,p,pixel,vec2(1.));
          if(mode<3){value=vec4(.5+.5*n,1.);return;}
          vec2 occlusion=campusShade(source,center,p,n,pixel,.004,1.2,vec2(1.,6.),.1,.001,.03);
          value=vec4(occlusion,0.,1.);
        }
      `)
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
      gl.useProgram(program)
      return [0, 1, 2, 3, 4, 5, 6].map(mode => {
        gl.uniform1i(gl.getUniformLocation(program, 'mode'), mode)
        const sun = gl.getUniformLocation(program, 'campusSunView')
        if (sun) gl.uniform4f(sun, mode === 5 ? .8 : -.8, 0, .6, mode >= 5 ? 1 : 0)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        const result = slots.map(slot => {
          const sample = new Uint8Array(4)
          gl.readBuffer(slot)
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, sample)
          return [...sample]
        })
        const error = gl.getError()
        if (error) throw Error('WebGL ' + error)
        return result
      })
    })
  }, shaders)
  for (const [index, samples] of results.entries()) {
    const [[flat], [edge], [slope], [near, bounce], [far, leak], [sunward], [away]] = samples
    assert.ok(flat[2] > 250 && edge[2] > 250)
    assert.ok(Math.abs(edge[0] - 128) < 2 && Math.abs(edge[1] - 128) < 2)
    assert.ok(slope[0] < 5 && slope[2] > 138 && slope[2] < 154)
    assert.ok(near[0] > 120 && far[0] < near[0] * .25)
    assert.ok(bounce[0] > bounce[1] && bounce[1] > bounce[2])
    assert.ok(leak[0] < bounce[0] * .52)
    assert.ok(bounce[3] > 200 && leak[3] === 0)
    // 只在右侧放低矮遮挡。精度足够时，太阳在遮挡物一侧应该有更深的接触影。
    if (index === 0) assert.deepEqual(sunward, away)
    else assert.ok(sunward[0] > away[0] + 10)
  }
})
