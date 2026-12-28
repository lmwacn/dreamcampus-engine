import assert from 'node:assert/strict'
import test from 'node:test'
import { createPassMeter } from '../scripts/profile-passes.mjs'
import { optionsFor, summarize, compareProfiles } from '../scripts/profile-render.mjs'

function driver(mode) {
  let active, ended = 0, deleted = 0, available = false, disjoint = false
  const gl = {
    canvas: { width:800, height:450 }, READ_FRAMEBUFFER:1, FRAMEBUFFER:2,
    QUERY_RESULT_AVAILABLE:3, QUERY_RESULT:4,
    getExtension: () => mode === 'unsupported' ? null : { GPU_DISJOINT_EXT:5, TIME_ELAPSED_EXT:6 },
    getParameter: key => { assert.equal(key,5); return disjoint },
    shaderSource() {}, attachShader() {}, linkProgram() {}, useProgram() {}, bindFramebuffer() {}, blitFramebuffer() {},
    createQuery() { return {} },
    beginQuery(target, q) { assert.equal(target,6); assert.ok(!active); active = q },
    endQuery() { assert.ok(active); active = undefined; ended++ },
    getQueryParameter(query, key) {
      if (key === gl.QUERY_RESULT_AVAILABLE) return available
      assert.ok(available, '未就绪时不能读取 GPU 结果')
      assert.equal(key,gl.QUERY_RESULT)
      return 1250000
    },
    deleteQuery() { deleted++ },
  }
  const meter = createPassMeter(gl)
  gl.linkProgram({})
  meter.warmup()
  gl.linkProgram({})
  function shader(source) {
    const shader = {}, p = {}
    gl.shaderSource(shader, source)
    gl.attachShader(p, shader)
    gl.linkProgram(p)
    gl.useProgram(p)
  }
  function drawFrame() {
    meter.frame()
    gl.bindFramebuffer(gl.FRAMEBUFFER,{})
    shader('#define SHADER_TYPE MeshDepthMaterial')
    meter.draw(2048,2048,42)
    shader('')
    gl.bindFramebuffer(gl.FRAMEBUFFER,{})
    meter.draw(400,225,25)
    gl.bindFramebuffer(gl.FRAMEBUFFER,{})
    meter.draw(800,450,150)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER,{})
    meter.draw(800,450,110)
    gl.blitFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER,{})
    shader('void gatherSurface()')
    meter.draw(400,225,1)
    shader('uniform float streak;')
    meter.draw(200,112,1)
    gl.bindFramebuffer(gl.FRAMEBUFFER,{})
    meter.draw(200,112,1)
    gl.bindFramebuffer(gl.FRAMEBUFFER,null)
    shader('uniform sampler2D localLightMap;')
    meter.draw(800,450,1)
    return meter.closeFrame()
  }
  const poll = async () => {
    if (mode === 'disjoint') disjoint = true
    if (mode !== 'timeout') available = true
  }
  return { meter, drawFrame, poll, verify() { assert.ok(!active); assert.equal(deleted,ended) } }
}

for (const mode of ['ok','unsupported','timeout','disjoint']) {
  test('分通道采样在同帧内汇总，计时状态 ' + mode, async () => {
    const {meter,drawFrame,poll,verify} = driver(mode)
    meter.start()
    const frames = [1,2].map(t => ({t,calls:8,triangles:331,stages:drawFrame()}))
    const gpuTimer = await meter.finish(poll)
    assert.equal(gpuTimer,mode)
    assert.deepEqual(meter.links, { load:1, warmup:1, sample:10 })
    const run = summarize({frames,raf:[0,1,2],gpuTimer}, {motion:'idle'})
    assert.equal(run.stages.main.passes,2)
    assert.equal(run.stages.main.calls,4)
    assert.equal(run.stages.main.triangles,520)
    assert.equal(run.stages.secondary.calls,2)
    assert.equal(run.stages.shadow.triangles,84)
    assert.equal(run.stages.shading.activeFrames,2)
    assert.equal(run.stages.blit.passes,2)
    assert.equal(run.stages.composite.calls,2)
    assert.equal(run.stages.highlights.passes,4)
    assert.ok(run.stages.highlights.cpuSubmitMs.p50 >= 0)
    if (mode === 'ok') assert.equal(run.stages.highlights.gpuMs.p95,2.5)
    else assert.equal(run.stages.highlights.gpuMs,null)
    verify()
  })
}

test('长队列与中断会释放查询。分通道采样不能与普通基线比较', async () => {
  const {meter,drawFrame,poll,verify} = driver('timeout')
  meter.start()
  for (let i=0;i<20;i++) drawFrame()
  assert.equal(await meter.finish(poll),'backlog')
  verify()
  meter.start()
  drawFrame()
  meter.cancel()
  verify()
  const args = ['a/dist/index.html','--hash','foo']
  const normal = optionsFor(args), detailed = optionsFor([...args,'--passes'])
  assert.equal(normal.passes,false)
  assert.equal(detailed.passes,true)
  assert.throws(() => compareProfiles({...normal,runs:[]}, {...detailed,runs:[]}), /不一致/)
})
