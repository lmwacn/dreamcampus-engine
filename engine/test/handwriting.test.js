import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { drawHandwriting, loadHandwritingFonts } from '../src/primitives.js'
import { handwritingFonts } from '../src/handwritingFonts.js'

test('手写工具导入不依赖 DOM，未加载字库时不能把系统替代字烘进图集', () => {
  assert.equal(typeof loadHandwritingFonts, 'function')
  assert.throws(() => drawHandwriting({}, '草稿', 0, 0, { size: 15 }), /loadHandwritingFonts/)
  for (const encoded of Object.values(handwritingFonts)) {
    const data = Buffer.from(encoded, 'base64')
    assert.equal(data.toString('ascii', 0, 4), 'wOF2')
    assert.equal(data.readUInt32BE(8), data.length)
  }
})

const skip = process.env.DREAMCAMPUS_BROWSER_TEST !== '1'
test('离线加载、字形、笔压、宽度与画布状态，重进书写位置保留同一笔迹', { skip }, async t => {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  // 直接测试公开模块。页面只提供三个本地文件，不从网络获取字体。
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (!['/primitives.js', '/handwriting.js', '/handwritingFonts.js'].includes(path)) return route.abort()
    return route.fulfill({ path: fileURLToPath(new URL('../src' + path, import.meta.url)) })
  })
  await page.goto('https://handwriting.test/')
  const result = await page.evaluate(async () => {
    const { loadHandwritingFonts: load, drawHandwriting: write } = await import('/primitives.js')
    const pending = load()
    const reused = pending === load()
    await pending
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 80
    const c = canvas.getContext('2d', { willReadFrequently: true })
    c.translate(3, 0)
    c.textAlign = 'right'
    c.textBaseline = 'middle'
    c.globalAlpha = .78
    c.fillStyle = '#8a6333'
    c.setLineDash([6, 5])
    const state = () => JSON.stringify([c.getTransform(), c.fillStyle, c.font, c.globalAlpha, c.lineWidth,
      c.getLineDash(), c.textAlign, c.textBaseline, c.strokeStyle])
    const initial = state()
    const line = (options = {}) => {
      c.clearRect(-3, 0, 480, 80)
      write(c, '作业订正 4 + 5 = 9  ∫ x² → ρ  Школа', 423, 40, {
        width: 380, size: 34, writer: 'one', tool: 'chalk', seed: 31, ...options,
      })
      return canvas.toDataURL()
    }
    const original = line()
    const pixels = c.getImageData(0, 0, 480, 80).data
    const xs = []
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) xs.push((i >> 2) % 480)
    const variants = [{ writer: 'two' }, { speed: .08 }, { speed: .96 }, { seed: 32 },
      ...['ballpoint', 'pen', 'marker', 'pencil', 'red', 'brush'].map(tool => ({ tool }))]
    const different = new Set([original, ...variants.map(line)]).size === variants.length + 1
    return {
      reused, same: line() === original, different, preserved: initial === state(),
      families: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family),
      left: Math.min(...xs), right: Math.max(...xs), count: xs.length,
    }
  })
  assert.deepEqual(result.families.sort(), Object.keys(handwritingFonts).sort())
  assert.ok(result.reused && result.same && result.different && result.preserved)
  assert.ok(result.count > 1000)
  assert.ok(result.left >= 43 && result.left < 55 && result.right <= 430 && result.right > 417)
})
