// 独立页串行巡检。用临时浏览器上下文隔离机位，避免上一张图的存档、缓存与按键干扰。
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { readQuality } from '../src/quality.js'
import { readCampusOptions, seasons, weatherNames } from '../src/campus.js'

const png = bytes => 'data:image/png;base64,' + bytes.toString('base64')
const save = (path, bytes) => writeFile(path, bytes, { flag: 'wx' })

async function readReference(path) {
  const mime = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' }[extname(path).toLowerCase()]
  if (!mime) throw new Error('参考图仅支持 JPG、PNG、WebP')
  return 'data:image/' + mime + ';base64,' + (await readFile(path)).toString('base64')
}

// 在空白页解码截图与参考图，学校脚本无法读取用户的本地参考照片。
async function compareImages({ current, reference }) {
  async function decode(url) {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  }
  const shot = await decode(current)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const ratio = Math.min(1, 160 / Math.max(shot.width, shot.height))
  canvas.width = Math.max(1, Math.round(shot.width * ratio))
  canvas.height = Math.max(1, Math.round(shot.height * ratio))
  function sample(image) {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data
  }
  const pixels = sample(shot)
  // 排除少量极端值。例如中心十字准星和孤立噪点不会把黑屏误报为有效画面。
  const ranges = [0, 1, 2].map(channel => {
    const values = pixels.filter((_, i) => i % 4 === channel).sort()
    return values[Math.floor(values.length * .99)] - values[Math.floor(values.length * .01)]
  })
  const colorRange = Math.max(...ranges)
  if (!reference) return { colorRange }

  const original = await decode(reference)
  // 仅同画幅提供 RGB 通道平均绝对差。差值不表示建筑、年代或机位是否还原。
  let rgbMAE = null
  if (original.width * shot.height === shot.width * original.height) {
    const other = sample(original)
    let difference = 0
    for (let i = 0; i < pixels.length; i++) if (i % 4 !== 3) difference += Math.abs(pixels[i] - other[i])
    rgbMAE = +(difference / (pixels.length * .75)).toFixed(3)
  }
  canvas.width = shot.width * 2
  canvas.height = shot.height
  ctx.fillStyle = '#1d2125'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const scale = Math.min(shot.width / original.width, shot.height / original.height)
  const w = original.width * scale, h = original.height * scale
  ctx.drawImage(original, (shot.width - w) / 2, (shot.height - h) / 2, w, h)
  ctx.drawImage(shot, shot.width, 0)
  return { colorRange, rgbMAE, image: canvas.toDataURL().split(',')[1] }
}

async function inspectImage(inspector, bytes, reference, path) {
  const { colorRange, rgbMAE, image } = await inspector.evaluate(compareImages, { current: png(bytes), reference })
  if (!reference) return { colorRange }
  if (!image) throw new Error('生成对照图失败，请检查图片尺寸')
  await save(path, Buffer.from(image, 'base64'))
  return { colorRange, comparison: { image: path, rgbMAE } }
}

function observeErrors(page, report) {
  page.on('crash', () => report('浏览器页面异常退出'))
  page.on('pageerror', error => report(error.stack || error.message))
  page.on('console', m => {
    if (m.type() === 'error' || /INVALID_(?:ENUM|VALUE|OPERATION|FRAMEBUFFER_OPERATION)|CONTEXT_LOST|feedback loop|WebGL.*OUT_OF_MEMORY/i.test(m.text()))
      report(m.text())
  })
  page.on('requestfailed', req => report(req.failure()?.errorText + ' ' + req.url()))
  page.on('response', res => {
    if (res.status() >= 400) report('HTTP ' + res.status() + ' ' + res.url())
  })
}

async function sampleScene() {
  const get = selectors => document.querySelector(selectors)
  const canvas = get('canvas#scene')
  if (!canvas?.checkVisibility() || !canvas.clientWidth || !canvas.clientHeight)
    throw new Error('场景画布 #scene 不存在或不可见')
  const gl = canvas.getContext('webgl2')
  if (!gl || gl.isContextLost()) throw new Error('WebGL 2 不可用或上下文丢失')
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const renderer = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
  // 只测浏览器动画回调的间隔。减少动态时，游戏可能跳过绘制，不能将此数值视作渲染帧率。
  const intervals = []
  let previous
  for (let i = 0; i < 13; i++) {
    const now = await new Promise(requestAnimationFrame)
    if (i) intervals.push(now - previous)
    previous = now
  }
  intervals.sort((a, b) => a - b)
  const labels = [...document.querySelectorAll('button[aria-pressed=true], select option:checked')].map(el => el.textContent.trim())
  const time = get('#readout, #time')?.textContent.trim()
  const locationName = get('#place,#location')?.textContent.trim()
  const error = gl.getError()
  if (error) throw new Error('WebGL 错误 0x' + error.toString(16))
  return {
    renderer, width: canvas.width, height: canvas.height, time, locationName, quality:canvas.dataset.quality, labels, activeHash: location.hash.slice(1),
    rafSamples: intervals.length, rafMedianMs: +((intervals[5] + intervals[6]) / 2).toFixed(2), rafMaxMs: +intervals.at(-1).toFixed(2),
  }
}

const screenshot = page => page.screenshot({
  type: 'png',
  // 页面仍在正常运行，仅在成像时排除指示器、地图及其他覆盖层。
  style: 'body *:not(#scene):not(:has(#scene)) { visibility: hidden !important }',
})

async function capture(page, inspector, url, base, { time, season, condition, quality, reference, walk }, result, report) {
  observeErrors(page, report)
  await page.addInitScript(() => {
    addEventListener('webglcontextlost', () => console.error('WebGL 上下文丢失'), true)
  })
  const start = performance.now()
  await page.goto(url.href)
  await page.waitForFunction(() => {
    const busy = document.querySelector('#busy, #status[role=status]')
    return !busy?.checkVisibility() || /失败|无法|丢失/.test(busy.innerText)
  })
  const error = await page.locator('#problem:visible, #busy:visible, #status[role=status]:visible').allTextContents()
  if (error.length) throw new Error(error.join(' '))
  const readyMs = Math.round(performance.now() - start)
  const { labels, ...metrics } = await page.evaluate(sampleScene)
  result.metrics = { readyMs, ...metrics, labels }
  if (metrics.activeHash !== url.hash.slice(1)) report('实际机位链接与请求不符，当前 #' + metrics.activeHash)
  if (time && metrics.time !== time) report('画面时刻与请求不符，实际 ' + metrics.time)
  if (season && !labels.some(label => [seasons[season], seasons[season] + '季'].includes(label)))
    report('画面未选中季节 ' + season)
  if (quality && metrics.quality !== quality) report('画面未启用画质 ' + quality)
  if (condition && !labels.includes(weatherNames[condition])) report('画面未选中天气 ' + condition)

  const before = await screenshot(page)
  await save(base + '.png', before)
  result.screenshot = base + '.png'
  const { colorRange, comparison } = await inspectImage(inspector, before, reference, base + '-compare.png')
  result.metrics.colorRange = colorRange
  if (colorRange <= 2) report('画面近乎纯色，请检查 #scene 是否完成绘制')
  if (comparison) result.comparison = comparison
  if (walk) {
    await page.locator('#scene').focus()
    await page.keyboard.down('w')
    try {
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 600)))
    } finally {
      await page.keyboard.up('w')
    }
    const after = await screenshot(page)
    const path = base + '-walk.png'
    await save(path, after)
    const check = await inspectImage(inspector, after, png(before), base + '-walk-compare.png')
    if (check.colorRange <= 2) report('前进后画面近乎纯色')
    result.walk = { screenshot: path, ...check.comparison, changed: check.comparison.rgbMAE > 0 }
  }
}

export async function captureViews({
  directory, views, output, time, season, condition, quality, reference, width = 960, height = 540, timeout = 90000, walk = false,
}) {
  if (!Array.isArray(views) || !views.length) throw new Error('请提供至少一个机位')
  if (views.some(v => !v || typeof v.id !== 'string' || !v.id.trim() ||
      typeof v.hash !== 'string' || v.hash.startsWith('#'))) throw new Error('请提供机位 id 和不带 # 的 hash')
  if (reference && views.length !== 1) throw new Error('一次只能对照一个机位')
  if (![width, height].every(n => Number.isInteger(n) && n >= 64 && n <= 4096)) throw new Error('截图宽高须为 64 至 4096 的整数')
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647) throw new Error('超时须为正整数毫秒且小于 2³¹')
  const file = resolve(directory, 'dist/index.html')
  await access(file)
  const url = pathToFileURL(file)
  for (const [key, value] of Object.entries({ time, season, condition, quality })) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  if (time !== undefined && !/^\d\d:\d\d$/.test(time)) throw new Error('时刻须为 HH:MM')
  readCampusOptions(url.search)
  readQuality(url.search)
  const photo = reference ? await readReference(reference) : undefined
  await mkdir(output, { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
  const results = []
  try {
    const inspector = await browser.newPage()
    for (const [i, view] of views.entries()) {
      const { id, name, site, hash } = view
      const errors = new Set()
      const report = message => errors.add(message.slice(0, 1000))
      const result = { id, name, site, hash }
      const stem = id.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 48)
      const base = resolve(output, String(i + 1).padStart(3, '0') + '-' + stem)
      url.hash = hash
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
      let timer
      try {
        page.setDefaultTimeout(timeout)
        await Promise.race([
          capture(page, inspector, url, base, { time, season, condition, quality, reference: photo, walk }, result, report),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('机位巡检超时 ' + timeout + ' ms')), timeout)
          }),
        ])
      } catch (error) {
        report(error.message)
      } finally {
        clearTimeout(timer)
        await page.close()
      }
      results.push({ ...result, ok: errors.size === 0, errors: [...errors] })
    }
  } finally {
    await browser.close()
  }
  return { ok: results.every(v => v.ok), results }
}
