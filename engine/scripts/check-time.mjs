// 在引擎目录运行 node scripts/check-time.mjs 学校目录 [更多学校目录]
// 直接操作成品界面的时间控件。浏览器时钟的大跨度跳转只触发一次动画帧。
import { chromium } from '@playwright/test'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const schools = process.argv.slice(2)
if (!schools.length) throw new Error('请传入已完成构建的学校目录')
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })

async function check(school) {
  const page = await browser.newPage({ viewport: { width: 780, height: 490 }, reducedMotion: 'no-preference' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error' || /INVALID_OPERATION|CONTEXT_LOST|feedback loop/i.test(m.text())) errors.push(m.text())
  })
  const start = pathToFileURL(resolve(school, 'dist/index.html')).href
  const advance = (ms) => page.clock.fastForward(ms)
  const load = async (suffix = '') => {
    await page.goto(start + suffix, { timeout: 90000 })
    await page.locator('#busy, #status[role="status"]').first().waitFor({ state: 'hidden', timeout: 90000 })
    await page.waitForFunction(() => document.querySelector('#time, #readout')?.textContent.length > 0)
  }
  const read = () => page.evaluate(() => {
    const text = document.querySelector('#readout')?.textContent ?? document.getElementById('time').textContent
    const [h, m] = text.split(':').map(Number)
    return 60 * h + m
  })
  const cycle = page.locator('#cycle, #cycleDay')
  const playing = () => cycle.evaluate((el) => el.checked ?? el.getAttribute('aria-pressed') === 'true')
  const toggle = () => cycle.evaluate((el) => el.click())
  const visibility = (hidden) => page.evaluate((value) => {
    if (value) Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    else delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  try {
    await page.clock.install()
    await load()
    assert.equal(await playing(), true)
    const fixed = '?time=15:12&season=winter&condition=rain'
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2000))
    await advance(1000)
    const origin = await read()
    for (const [ms, elapsed] of [[1000, 2], [59000, 120], [300000, 720], [360000, 1440]]) {
      await advance(ms)
      assert.equal(await read(), (origin + elapsed) % 1440, school + ' 走时 ' + elapsed)
    }
    await visibility(true)
    await advance(420000)
    await visibility(false)
    await advance(90000)
    assert.equal(await read(), origin, '后台返回首帧不补时')
    await advance(3000)
    assert.equal(await read(), (origin + 6) % 1440)
    await page.locator('#minute, #minutes, #hour').evaluate((el) => {
      el.value = '1438'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await advance(60000)
    assert.equal(await playing(), false)
    assert.equal(await read(), 1438)
    await toggle()
    await advance(2000)
    await advance(1000)
    assert.equal(await read(), 0, '跨午夜')
    await toggle()
    await advance(120000)
    assert.equal(await read(), 0, '暂停后固定')
    await page.clock.resume()
    await load(fixed)
    assert.equal(await playing(), false)
    await advance(66000)
    assert.equal(await read(), 912, '显式时刻固定')
    const labels = await page.locator('button[aria-pressed="true"], select option:checked').allTextContents()
    assert.ok(labels.some((s) => ['冬', '冬季'].includes(s.trim())), '同一链接指定冬季 ' + labels)
    assert.ok(labels.some((s) => s.trim() === '下雨'), '同一链接指定下雨 ' + labels)
    const automatic = page.locator('[data-cycle-mode=auto]')
    if (await automatic.count()) {
      // 独立页面也能重播联机收到的服务端时刻，直接检验实际学校里各自的日照和天气控件。
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2000))
      const signal = ms => page.evaluate(detail => window.dispatchEvent(new CustomEvent('campus:time', { detail })), ms)
      const date = async (season, weather) => {
        const current = await page.locator('button[aria-pressed="true"], select option:checked').allTextContents()
        assert.ok(current.some(s => s.trim() === season || s.trim() === season + '季'), school + ' 换季 ' + current)
        assert.ok(current.some(s => s.trim() === weather), school + ' 变天 ' + current)
      }
      await signal(180000)
      await advance(1000)
      assert.equal(await read(), 912, '校时不能覆盖手动定格')
      await automatic.evaluate(el => el.click())
      await advance(1000)
      assert.equal(await playing(), true)
      await date('春', '阴天')
      for (const [ms, season, weather] of [
        [60000, '春', '下雨'], [60000, '春', '雨后'], [600000, '夏', '晴天'],
        [720000, '秋', '阴天'], [720000, '冬', '下雪'], [720000, '春', '阴天'],
      ]) {
        await advance(ms)
        await date(season, weather)
      }
      await page.locator('[data-cycle-mode=fixed]').evaluate(el => el.click())
      const pinned = await read()
      await advance(160000)
      assert.equal(await read(), pinned, '手动固定时不继续走时')
      await date('春', '阴天')
      await page.clock.resume()
      console.log(basename(school), '已验证四季轮换、雨雪、固定与联机校时')
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await load()
    assert.equal(await playing(), false, '减少动态效果')
    await toggle()
    assert.equal(await playing(), true, '允许手动开启')
    await advance(1000)
    const before = await read()
    await advance(10000)
    assert.equal(await read(), (before + 20) % 1440)
    assert.deepEqual(errors, [])
    console.log(basename(school), '已验证自动走时、低帧率、后台恢复、手动暂停、跨午夜、统一时刻季节天气链接与减少动态')
  } finally {
    await page.close()
  }
}

try {
  for (const school of schools) await check(school)
} finally {
  await browser.close()
}
