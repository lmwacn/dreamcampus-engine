import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { captureViews } from '../toolkit/visual.mjs'

const view = hash => ({ id: '../' + hash, name: '巡检 ' + hash, site: 'main', hash })

test('巡检在启动浏览器前拒绝歧义对照、错误环境参数、尺寸与未构建的入口', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dc-visual-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const run = options => captureViews({ directory, views: [view('one')], ...options })
  await assert.rejects(run({}), /index.html/)
  await mkdir(join(directory, 'dist'))
  await writeFile(join(directory, 'dist/index.html'), '')
  await assert.rejects(run({ views: [] }), /机位/)
  await assert.rejects(run({ views: [view('#bad')] }), /hash/)
  await assert.rejects(run({ width: 0 }), /宽高/)
  await assert.rejects(run({ height: NaN }), /宽高/)
  await assert.rejects(run({ timeout: -1 }), /超时/)
  await assert.rejects(run({ views: [view('a'), view('b')], reference: 'a.jpg' }), /对照/)
  await assert.rejects(run({ reference: 'a.svg' }), /参考图/)
  await assert.rejects(run({ time: '24:00' }), /时刻/)
  await assert.rejects(run({ season: 'summerr' }), /season/)
  await assert.rejects(run({ condition: 'storm' }), /condition/)
  await assert.rejects(run({ quality: 'max' }), /画质/)
})

// 与三校实景巡检一样依赖本机 Chrome，运行 DREAMCAMPUS_BROWSER_TEST=1 node --test test/toolkit-visual.test.js。
test('独立巡检验证真实画布、错误隔离、前进和参考图对照，不覆盖报告', {
  skip: process.env.DREAMCAMPUS_BROWSER_TEST !== '1',
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dc-render-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const output = join(directory, 'report')
  const options = { directory, output, width: 320, height: 180 }
  await mkdir(join(directory, 'dist'))
  await writeFile(join(directory, 'dist/index.html'), `<!doctype html>
    <style>body{margin:0} #hud{position:fixed;inset:0;background:linear-gradient(red,green)}</style>
    <canvas id="scene" width="320" height="180" tabindex="0"></canvas><div id="hud"></div>
    <script>
      const hash = location.hash.slice(1)
      document.querySelector('#scene').dataset.quality = new URLSearchParams(location.search).get('quality') ?? 'natural'
      const gl = document.getElementById('scene').getContext('webgl2', {preserveDrawingBuffer:true})
      function paint(x) {
        gl.disable(gl.SCISSOR_TEST)
        gl.clearColor(0,0,0,1)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.enable(gl.SCISSOR_TEST)
        gl.scissor(0,0,x,180)
        gl.clearColor(1,0,0,1)
        gl.clear(gl.COLOR_BUFFER_BIT)
      }
      paint(hash === 'blank' ? 0 : 160)
      if (hash === 'wrong') location.hash = 'elsewhere'
      if (hash === 'bad') gl.enable(999999)
      if (hash === 'missing') new Image().src = 'missing-texture.png'
      if (hash === 'error') throw new Error('场景初始化异常')
      window.onkeydown = e => { if(e.key === 'w') paint(240) }
    </script>`)
  const run = await captureViews({ ...options, views: ['blank', 'bad', 'missing', 'error', 'wrong', 'ok'].map(view) })
  const [blank, bad, missing, error, wrong, good] = run.results
  assert.equal(run.ok, false)
  assert.match(blank.errors.join(), /纯色/)
  assert.match(bad.errors.join(), /WebGL/)
  assert.match(missing.errors.join(), /missing-texture.png/)
  assert.match(error.errors.join(), /场景初始化异常/)
  assert.match(wrong.errors.join(), /机位链接/)
  assert.equal(good.ok, true, good.errors.join())
  assert.equal(good.metrics.activeHash, 'ok')
  assert.equal(dirname(good.screenshot), output)
  assert.equal(good.metrics.colorRange, 255)
  assert.ok(good.metrics.rafSamples > 0)
  const compare = await captureViews({ ...options, views: [view('ok')], quality: 'high', reference: good.screenshot, walk: true })
  const [shot] = compare.results
  assert.equal(compare.ok, true, shot.errors.join())
  assert.equal(shot.metrics.quality, 'high')
  assert.equal(shot.comparison.rgbMAE, 0)
  assert.ok(shot.walk.rgbMAE > 0 && shot.walk.changed)
  for (const path of [shot.comparison.image, shot.walk.screenshot, shot.walk.image])
    assert.equal((await readFile(path)).toString('ascii', 1, 4), 'PNG')
  const again = await captureViews({ ...options, views: [view('ok')] })
  assert.equal(again.ok, false)
  assert.match(again.results[0].errors.join(), /EEXIST/)
})
