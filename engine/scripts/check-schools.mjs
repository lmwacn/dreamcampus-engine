// 学校完成构建后，从引擎仓库运行 node scripts/check-schools.mjs 学校目录 [更多学校目录]
// 使用学校已经安装的 Playwright，按同一组按键验证各校独立页。
import { createRequire } from 'node:module'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, realpathSync } from 'node:fs'
import assert from 'node:assert/strict'

const schools = process.argv.slice(2)
if (!schools.length) throw new Error('请传入已完成构建的学校目录')
const { chromium, expect } = createRequire(resolve(schools[0], 'package.json'))('@playwright/test')
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
const options = { timeout: 15000 }
try {
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version
  for (const school of schools) {
    const fromSchool = createRequire(resolve(school,'package.json'))
    assert.equal(realpathSync(fromSchool.resolve('@dreamcampus/engine/school.schema.json')),
      realpathSync(new URL('../school.schema.json',import.meta.url)), school)
    const page = await browser.newPage({ viewport: { width: 1120, height: 740 }, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(resolve(school, 'dist/index.html')).href)
    await page.locator('#busy, #status[role="status"]').filter({ visible: true }).first().waitFor({ state: 'hidden', timeout: 60000 })
    const canvas = page.locator('#scene')
    const fly = page.locator('#fly')
    await canvas.click({ position: { x: 510, y: 369 }, timeout: 60000 })
    const locked = () => canvas.evaluate(el => document.pointerLockElement === el)
    await expect.poll(locked, options).toBe(true)
    await page.keyboard.down('Alt')
    await expect.poll(locked, options).toBe(false)
    await page.keyboard.up('Alt')
    await expect.poll(locked, options).toBe(true)
    const press = key => page.keyboard.press(key)
    await press('Escape')
    await expect.poll(locked, options).toBe(false)
    await press('f')
    await expect(fly).toHaveAttribute('aria-label', '降落', options)
    await page.keyboard.down('e')
    await page.waitForFunction(() => new Promise(resolve => {
      let n = 12
      function frame() { if (--n) requestAnimationFrame(frame); else resolve(true) }
      requestAnimationFrame(frame)
    }))
    await page.keyboard.up('e')
    await press('f')
    await expect(fly).toHaveAttribute('aria-label', '取消降落', options)
    await press('f')
    await expect(fly).toHaveAttribute('aria-label', '降落', options)
    await press('f')
    await expect(fly).toHaveAttribute('aria-pressed', 'false', options)
    await press('m')
    await expect(page.locator('dialog[open]')).toBeVisible(options)
    await press('Escape')
    await expect(page.locator('dialog[open]')).toHaveCount(0, options)
    await press('p')
    await expect(page.locator('#print')).toBeVisible(options)
    await press('Escape')
    await expect(page.locator('dialog[open]')).toHaveCount(0, options)
    await press('r')
    await expect(fly).toHaveAttribute('aria-label', '飞行', options)
    assert.deepEqual(errors, [])
    console.log(basename(school), version, '锁定、临时释放、退出、起降与悬停、地图、留影、复位通过')
    await page.close()
  }
} finally {
  await browser.close()
}
