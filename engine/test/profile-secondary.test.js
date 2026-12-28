import assert from 'node:assert/strict'
import test from 'node:test'
import { createPassMeter } from '../scripts/profile-passes.mjs'
import { summarize } from '../scripts/profile-render.mjs'

test('同帧按非空副相机目标去重，识别同尺寸的独立缓冲，下一帧可重新计入', () => {
  const gl = {
    canvas: { width: 800, height: 450 }, FRAMEBUFFER: 1, READ_FRAMEBUFFER: 2,
    getExtension: () => null, bindFramebuffer() {}, blitFramebuffer() {},
    shaderSource() {}, attachShader() {}, useProgram() {},
  }
  const meter = createPassMeter(gl)
  const first = {}, second = {}, geometry = {}, shader = {}, gather = {}
  gl.shaderSource(shader, 'void gatherSurface()')
  gl.attachShader(gather, shader)
  meter.start()
  meter.frame()
  gl.useProgram(geometry)
  gl.bindFramebuffer(gl.FRAMEBUFFER, first)
  meter.draw(400, 225, 12)
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, {})
  meter.draw(400, 225, 10)
  gl.blitFramebuffer()
  meter.draw(400, 225, 8)
  gl.bindFramebuffer(gl.FRAMEBUFFER, second)
  meter.draw(400, 225, 6)
  gl.bindFramebuffer(gl.FRAMEBUFFER, first)
  meter.draw(400, 225, 4)
  gl.bindFramebuffer(gl.FRAMEBUFFER, {})
  meter.draw(300, 180, 0, false)
  meter.draw(0, 0, 2)
  gl.useProgram(gather)
  meter.draw(400, 225, 1)
  gl.useProgram(geometry)
  gl.bindFramebuffer(gl.FRAMEBUFFER, {})
  meter.draw(800, 450, 120)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  meter.draw(400, 225, 2)
  const stages = meter.closeFrame()
  assert.deepEqual(stages.secondary.viewports, ['400x225', '400x225'])
  assert.ok(stages.secondary.passes > 2)
  assert.equal(stages.secondary.calls, 7)
  assert.equal(stages.main.calls, 1)
  assert.equal(stages.shading.calls, 1)
  assert.equal(stages.screen.calls, 1)
  meter.frame()
  gl.bindFramebuffer(gl.FRAMEBUFFER, first)
  meter.draw(400, 225, 12)
  assert.deepEqual(meter.closeFrame().secondary.viewports, ['400x225'])
  meter.cancel()
})

function frame(t, ...viewports) {
  const n = viewports.length
  const stages = n ? { secondary: {
    viewports, calls: n * 2, triangles: n * 10, passes: n, cpuMs: .2, gpuMs: 0,
  } } : {}
  return { t, stages, calls: 3 + n * 2, triangles: 90 + n * 10 }
}

function report(frames, gpuTimer = 'unsupported') {
  return summarize({ frames, raf: frames.map(f => f.t), gpuTimer }, { motion: 'idle' })
}

test('间隔归给前一个绘制帧，同组次序不影响组合，末帧只计工作量', () => {
  const a = '800x450', b = '610x343'
  const frames = [
    frame(10), frame(21, a, b), frame(81, b, a), frame(131, a), frame(172, b, b, a),
  ]
  const run = report(frames)
  assert.equal(run.stages.secondary.gpuMs, null)
  const { byCount, byViewport } = run.secondaryFrames
  assert.deepEqual(byCount[0].drawMs, { p50: 11, p95: 11, max: 11 })
  assert.equal(byCount[1].drawMs.p95, 41)
  assert.deepEqual(byCount[2], {
    frames: 2, percent: 40, calls: 14, triangles: 220, secondaryCalls: 8, secondaryTriangles: 40,
    intervals: 2, drawMs: { p50: 50, p95: 60, max: 60 }, over50Ms: 1,
  })
  assert.deepEqual(byViewport['610x343+800x450'], byCount[2])
  assert.deepEqual(byViewport['610x343+610x343+800x450'], byCount['3+'])
  assert.equal(byCount['3+'].frames, 1)
  assert.equal(byCount['3+'].intervals, 0)
  assert.equal(byCount['3+'].drawMs, null)
  assert.equal(Object.values(byCount).reduce((n, row) => n + row.intervals, 0), frames.length - 1)
  assert.equal('secondaryFrames' in report(frames, null), false)
})

test('组合明细有界，溢出不丢工作量，取景达到四个仍归入 3+ 组', () => {
  const frames = Array.from({ length: 20 }, (_, i) => frame(i, i + 1 + 'x120', '2x2', '3x3', '4x4'))
  const { byCount, byViewport } = report(frames).secondaryFrames
  assert.equal(byCount['3+'].percent, 100)
  assert.equal(byCount[0].frames, 0)
  assert.equal(byCount[0].drawMs, null)
  assert.equal(Object.keys(byViewport).length, 17)
  assert.equal(byViewport.other.frames, 4)
  assert.equal(byViewport.other.intervals, 3)
  assert.equal(byViewport.other.secondaryTriangles, 160)
})
