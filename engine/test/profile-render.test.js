import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { installMeter } from '../scripts/profile-meter.mjs'
import { buildDigest, compareProfiles, optionsFor, summarize } from '../scripts/profile-render.mjs'

test('成品以实际文件的完整字节计算摘要，缺失文件不能当作空构建', async () => {
  const file = new URL(import.meta.url)
  const expected = createHash('sha256').update(await readFile(file)).digest('hex')
  assert.equal(await buildDigest(file), expected)
  await assert.rejects(buildDigest(new URL('./absent-build.html', file)), { code: 'ENOENT' })
})

const route = ['校园目录/dist/index.html', '--hash', 'view=塑胶跑道']

test('按成品相对路径定格视点、时刻、天气与显式画质，旧构建不强加档位', () => {
  const input = optionsFor(route)
  assert.equal(input.url.protocol, 'file:')
  assert.equal(decodeURIComponent(input.url.hash), '#view=塑胶跑道')
  assert.deepEqual(Object.fromEntries(input.url.searchParams), { time: '15:12', season: 'summer', condition: 'sunny' })
  assert.equal(input.quality, undefined)
  assert.equal(input.touch, false)
  assert.equal(input.dpr, 1)
  const custom = optionsFor([...route, '--condition', 'after', '--quality', 'performance', '--width', '1280', '--height', '720',
    '--duration', '10.5', '--warmup', '0', '--repeat', '3', '--motion', 'walk', '--touch', '--dpr', '1.75'])
  assert.equal(custom.touch, true)
  assert.equal(custom.dpr, 1.75)
  assert.equal(custom.url.searchParams.get('quality'), 'performance')
  assert.equal(custom.url.searchParams.get('condition'), 'after')
  assert.deepEqual(custom.viewport, { width: 1280, height: 720 })
  assert.equal(custom.duration, 10.5)
  assert.equal(custom.warmup, 0)
  assert.equal(custom.repeat, 3)
  assert.equal(custom.motion, 'walk')
})

test('拒绝错误的画质、天气、时刻、机位与采样参数', () => {
  for (const [key, value] of [
    ['quality', 'cinema'], ['motion', 'move'], ['condition', 'winter'], ['time', '24:00'], ['time', 'night'],
    ['width', '0'], ['height', '720.5'], ['warmup', '-1'], ['duration', 'NaN'], ['repeat', '0'], ['repeat', '1.5'],
    ['output', ''], ['baseline', '  '], ['dpr', '0'], ['dpr','Infinity'], ['dpr','7'],
  ]) assert.throws(() => optionsFor([...route, '--' + key, value]))
  assert.throws(() => optionsFor([]))
  assert.throws(() => optionsFor(['index.html', '--hash', '#view']))
  assert.throws(() => optionsFor(['index.html']))
})

const frame = (t, calls, yaw = 0, x = 0) => ({ t, calls, triangles: calls * 100, pose: { yaw, x, z: 2 } })
const sample = {
  frames: [frame(1, 4, 3.14), frame(20, 8, -3.14), frame(73, 5, -2.91, 1.2)],
  raf: [0, 16, 32, 48, 64, 80], quality: 'natural', targetPeakBytes: 12340,
}

test('只对有提交的帧统计间隔，空闲动画回调单独计数，镜头跨正负 π 不误报整圈', () => {
  const result = summarize(sample, { quality: 'natural', motion: 'turn' })
  assert.deepEqual(result.rafMs, { p50: 16, p95: 16, max: 16 })
  assert.deepEqual(result.drawMs, { p50: 19, p95: 53, max: 53 })
  assert.equal(result.rafCount, 5)
  assert.equal(result.drawFrames, 3)
  assert.equal(result.calls.p50, 5)
  assert.equal(result.triangles.p95, 800)
  assert.equal(result.targetPeakBytes, 12340)
  assert.equal(result.maxWalkMeters, 1.2)
  assert.ok(result.maxTurnDegrees > 13 && result.maxTurnDegrees < 14)
})

test('档位落空、转动无响应、行走受阻和单帧不会被当作有效结果', () => {
  const still = { ...sample, frames: sample.frames.slice(0, 2) }
  assert.throws(() => summarize(still, { motion: 'walk' }), /行走/)
  assert.throws(() => summarize(still, { motion: 'turn' }), /转向/)
  assert.throws(() => summarize(still, { motion: 'idle', quality: 'high' }), /画质/)
  assert.throws(() => summarize(sample, { motion: 'idle' }), /静止/)
  assert.equal(summarize({ ...still, frames: still.frames.map(f => ({ ...f, pose: null })) }, { motion: 'idle' }).cameraSamples, 0)
  assert.throws(() => summarize({ ...still, frames: [frame(10, 3)] }, { motion: 'idle' }), /绘制帧数不足/)
  assert.equal(summarize(still, { motion: 'idle' }).drawFrames, 2)
})

test('同一机位可对比旧版与新档位，采用各轮 P95 的中位数，不混用不同天气或负载路线', () => {
  const collect = p95 => ({
    ...summarize(sample, { motion: 'turn' }), renderer: 'Test',
    drawMs: { p50: 16, p95 },
  })
  const old = { ...optionsFor(route), browser: 'Test', runs: [40, 30, 100].map(collect) }
  const fresh = { ...old, url: optionsFor([...route, '--quality', 'natural']).url, runs: [20, 30, 40].map(collect) }
  assert.deepEqual(compareProfiles(old, fresh).drawP95Ms, { before: 40, after: 30, percent: -25 })
  assert.throws(() => compareProfiles(old, { ...fresh, motion: 'walk' }), /不一致/)
  assert.throws(() => compareProfiles(old, { ...fresh, touch: true }), /不一致/)
  assert.throws(() => compareProfiles(old, { ...fresh, dpr: 2 }), /不一致/)
  fresh.url.searchParams.set('condition', 'rain')
  assert.throws(() => compareProfiles(old, fresh), /不一致/)
})

test('只计场景绘制，实例三角形按份数统计，附件复用不重算，删除后峰值可复位', async () => {
  class Canvas extends EventTarget {
    getContext() { return gl }
  }
  const canvas = Object.assign(new Canvas(), { id: 'scene', width: 120, height: 80, dataset: {} })
  const window = new EventTarget()
  const document = Object.assign(new EventTarget(), { activeElement: canvas, hasFocus: () => true })
  let tick = 0, current, view
  const gl = {
    canvas, drawingBufferWidth: 120, drawingBufferHeight: 80,
    RENDERER: 1, TRIANGLES: 2, RGBA8: 3, TRIANGLE_STRIP: 4, DEPTH_COMPONENT24: 5,
    getExtension: () => null, getParameter: key => key === 1 ? 'Test' : current,
    isContextLost: () => false, getError: () => 0,
    getUniformLocation: () => ({}), uniformMatrix4fv() {},
    texStorage2D() {}, framebufferTexture2D() {}, renderbufferStorageMultisample() {},
    framebufferRenderbuffer() {}, deleteTexture() {}, drawElementsInstanced() {}, drawArrays() {},
  }
  const frame = cb => {
    tick += 10
    if (tick % 20 === 0) {
      gl.uniformMatrix4fv(view, false, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
      gl.drawElementsInstanced(gl.TRIANGLES, 9, 0, 0, 5)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 6)
    }
    cb(tick)
  }
  runInNewContext('(' + installMeter.toString() + ')()', {
    HTMLCanvasElement: Canvas, document, window, requestAnimationFrame: frame, performance: { now: () => tick },
  })
  new Canvas().getContext('webgl2')
  assert.equal(window.sampleCampus, undefined)
  canvas.getContext('webgl2')
  view = gl.getUniformLocation({}, 'viewMatrix')
  current = {}
  gl.renderbufferStorageMultisample(0, 4, gl.DEPTH_COMPONENT24, 4, 4)
  gl.framebufferRenderbuffer(0, 0, 0, current)
  current = {}
  gl.texStorage2D(0, 2, gl.RGBA8, 8, 8)
  for (let i = 0; i < 2; i++) gl.framebufferTexture2D(0, 0, 0, current)
  const config = { motion: 'idle', warmup: 0, duration: .5 }
  const sample = await window.sampleCampus(config)
  assert.equal(sample.targetPeakBytes, 256 + 320)
  assert.equal(sample.peakBySize['8x8'], 320)
  assert.equal(sample.viewportCounts['120x80'].frames, 25)
  assert.equal(sample.viewportCounts['120x80'].triangles, 475)
  assert.equal(sample.incomplete, false)
  const result = summarize(sample, config)
  assert.equal(result.calls.p50, 2)
  assert.equal(result.triangles.p50, 19)
  assert.equal(result.drawMs.p50, 20)
  assert.equal(result.rafMs.p50, 10)
  gl.deleteTexture(current)
  assert.equal((await window.sampleCampus(config)).targetPeakBytes, 256)
  document.hidden = true
  await assert.rejects(window.sampleCampus(config), /焦点/)
})
