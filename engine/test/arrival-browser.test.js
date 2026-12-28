import test from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { campusPage } from '../src/campus-page.js'

const skip = process.env.DREAMCAMPUS_BROWSER_TEST !== '1'

test('进校页等候主包、按阶段显示进度，久等或下载失败时可以重试', { skip }, async t => {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 568 } })
  const dir = await mkdtemp(join(tmpdir(), 'campus-arrival-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const cover = join(dir, 'cover.webp')
  const data = await page.evaluate(() => document.createElement('canvas').toDataURL('image/webp'))
  await writeFile(cover, Buffer.from(data.split(',')[1], 'base64'))
  const html = await campusPage(`<!doctype html><meta charset="utf-8"><style>/* CSS */</style>
    <div class="dc-arrival" role="status"><strong>校园</strong><!-- campus-arrival --></div>
    <script src="/app.js"></script>`, '', cover)
  let fail = false
  await page.clock.install()
  await page.route('http://arrival.test/', route => route.fulfill({ contentType:'text/html', body:html }))
  await page.route('**/app.js', route => fail ? route.abort() : route.fulfill({
    contentType:'text/javascript', body:'window.loading = document.querySelector(".dc-arrival").arrival',
  }))
  await page.goto('http://arrival.test/')
  const bar = page.getByRole('progressbar', { name:'进校进度' })
  const retry = page.getByRole('button', { name:'重新加载' })
  await expect(bar).toBeVisible()
  await expect(bar).not.toHaveAttribute('value')
  await expect(retry).toBeHidden()
  await page.clock.fastForward(25100)
  await expect(retry).toBeInViewport()
  await page.evaluate(() => window.loading.stage(36, '正在搭建校区建筑'))
  await expect(bar).toHaveAttribute('value', '36')
  await expect(page.locator('.dc-info b')).toHaveText('36%')
  await expect(page.locator('.dc-plane')).toBeVisible()
  await expect(retry).toBeHidden()
  await page.evaluate(() => window.loading.finish())
  await expect(page.locator('.dc-arrival')).toBeHidden()
  await page.evaluate(() => window.loading.recover())
  await expect(retry).toBeInViewport()
  await page.evaluate(() => window.loading.hide())
  await expect(page.locator('.dc-arrival')).toBeHidden()
  fail = true
  await page.reload()
  await expect(page.locator('.dc-info')).toContainText('加载失败')
  await expect(retry).toBeInViewport()
  fail = false
  await retry.click()
  await expect(bar).toBeVisible()
  await expect(retry).toBeHidden()
})
