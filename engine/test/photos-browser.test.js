import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const skip = process.env.DREAMCAMPUS_BROWSER_TEST !== '1'

test('实景照片支持小屏标记、文件校验、失败保留草稿和切换地点', { skip }, async t => {
  const browser = await chromium.launch({channel:'chrome'})
  t.after(() => browser.close())
  const page = await browser.newPage({viewport:{width:320,height:568},isMobile:true,hasTouch:true})
  const errors = [], posts = []
  page.on('pageerror',error => errors.push(error.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/') {
      return route.fulfill({
        contentType:'text/html', body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="campus-social"></div>',
      })
    }
    if (url.pathname === '/api/photos') {
      if (request.method() === 'GET') return route.fulfill({json:{ photos:[] }})
      posts.push(url)
      if (posts.length === 1) return route.fulfill({status:429,contentType:'text/plain',body:'请稍后重试'})
      return route.fulfill({status:201,json:{id:'ok',status:'pending'}})
    }
    if (!['/photos.js','/photos-style.js','/style.js'].includes(url.pathname)) return route.abort()
    const file = new URL('../src/multiplayer'+url.pathname,import.meta.url)
    return route.fulfill({contentType:'text/javascript',path:fileURLToPath(file)})
  })
  await page.goto('http://photo.test/')
  await page.evaluate(async () => {
    const { createPhotos } = await import('/photos.js')
    const { style } = await import('/style.js')
    const css = document.createElement('style')
    css.textContent = style
    const canvas = document.createElement('canvas')
    canvas.width = 390
    canvas.height = 844
    window.pose = { scene:'main/outside', x:2, y:1, z:4, yaw:0, pitch:0 }
    window.photos = createPhotos({
      school:'test', title:'照片测试', canvas, getPoseSnapshot:() => ({...window.pose}),
      getPhotoPlace:() => '教学楼前',
      renderPhotoView:() => {
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#ace'
        ctx.fillRect(0,0,canvas.width,canvas.height)
      },
    })
    document.getElementById('campus-social').append(css,window.photos.dialog)
    window.photos.open()
  })
  const dialog = page.locator('#co-photos-panel')
  const file = page.locator('#cp-file')
  const submit = page.locator('#cp-submit')
  for (const [width,height] of [[320,568],[568,256],[1080,720],[390,844]]) {
    await page.setViewportSize({width,height})
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth && d.clientHeight <= innerHeight))
    const point = page.locator('#cp-point')
    const box = await point.boundingBox()
    await point.tap({position:{x:box.width * .23,y:box.height * .75}})
    const pin = await page.locator('#cp-pin').evaluate(el => [parseFloat(el.style.left),parseFloat(el.style.top)])
    assert.ok(Math.abs(pin[0]-23)<3 && Math.abs(pin[1]-75)<3, JSON.stringify(pin))
  }
  await file.setInputFiles({name:'bad.png',mimeType:'image/png',buffer:Buffer.from('bad')})
  await expect(page.locator('#cp-error')).toContainText('无法读取')
  await expect(submit).toBeDisabled()
  const png = await page.locator('#cp-frame').evaluate(canvas => canvas.toDataURL().split(',')[1])
  await file.setInputFiles({name:'test.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
  await expect(page.locator('#cp-preview')).toBeVisible()
  await page.locator('#cp-note').fill('门边一棵树')
  await page.locator('#cp-share').check()
  await submit.click()
  await expect(page.locator('#cp-error')).toHaveText('请稍后重试')
  await expect(page.locator('#cp-note')).toHaveValue('门边一棵树')
  await page.locator('#cp-view').click()
  await expect(page.locator('#cp-info')).toContainText('还没有公开照片')
  await page.locator('#cp-add').click()
  await expect(page.locator('#cp-preview')).toBeVisible()
  await submit.click()
  await expect(page.locator('#cp-result')).toContainText('审核通过后')
  assert.equal(posts.length,2)
  assert.equal(posts[1].searchParams.get('scene'),'main/outside')
  await page.locator('#cp-done').click()
  await page.evaluate(() => { window.pose.scene = 'main/inside/a/1'; window.photos.open() })
  await expect(page.locator('#cp-note')).toHaveValue('')
  await expect(page.locator('#cp-share')).not.toBeChecked()
  await expect(submit).toBeDisabled()
  assert.equal(await page.locator('#cp-preview').getAttribute('src'),null)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  assert.deepEqual(errors,[])
})
