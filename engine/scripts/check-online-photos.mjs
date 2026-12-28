import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { expect } from '@playwright/test'

// 只在 check-online 启动的临时数据库中模拟审核，正式网页没有审核入口。
export async function checkPhotos(a, b, school, database) {
  const db = new DatabaseSync(database)
  const wait = { timeout:15000 }
  const note = '窗外的树 <b>不是标签</b>'
  const photo = {
    name:'school.png', mimeType:'image/png',
    buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),
  }
  async function submit(page, share) {
    await page.locator('#co-photos').click()
    await expect(page.locator('#cp-share')).not.toBeChecked()
    // WebGL 默认不保留画面，保证点按之前已同步重绘并复制了校园，而非空白帧。
    const visible = await page.locator('#cp-frame').evaluate(canvas => {
      const bytes = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
      return bytes.some((v,i) => i%4 !== 3 && v > 8)
    })
    assert.ok(visible, school+' 应能看到当前位置预览')
    await page.locator('#cp-point').press('ArrowRight')
    await page.locator('#cp-file').setInputFiles(photo)
    await page.selectOption('#cp-year','2018')
    await page.fill('#cp-note',share ? note : '仅供建模')
    if (share) await page.locator('#cp-share').check()
    const pending = page.waitForResponse(r => r.request().method()==='POST' && new URL(r.url()).pathname==='/api/photos',wait)
    await page.locator('#cp-submit').click()
    const response = await pending
    assert.equal(response.status(),201,await response.text())
    const { id,status } = await response.json()
    assert.equal(status,share?'pending':'private')
    await expect(page.locator('#cp-result')).toContainText(share?'审核通过后':'仅供建模',wait)
    await page.locator('#cp-done').click()
    const row = db.prepare('SELECT * FROM campus_photos WHERE id=?').get(id)
    assert.equal(row.status,status)
    assert.equal(row.school_id,school)
    assert.equal(row.scene_id,new URL(response.url()).searchParams.get('scene'))
    assert.equal(row.year,2018)
    assert.equal(row.pin_x,.525)
    assert.equal(row.pin_y,.5)
    assert.ok(Number.isFinite(row.yaw) && Number.isFinite(row.pitch))
    return id
  }
  try {
    await submit(a,false)
    const pending = await submit(b,true)
    await a.locator('#co-photos').click()
    await a.locator('#cp-view').click()
    await expect(a.locator('#cp-info')).toContainText('还没有公开照片',wait)
    const approved = db.prepare("UPDATE campus_photos SET status='public' WHERE id=? AND status='pending'").run(pending)
    assert.equal(approved.changes,1)
    await a.locator('#cp-view').click()
    const figures = a.locator('#cp-list figure')
    await expect(figures).toHaveCount(1,wait)
    await expect(figures).toContainText(note)
    await expect(figures.locator('b b')).toHaveCount(0)
    await expect.poll(() => figures.locator('img').evaluate(image => image.naturalWidth),wait).toBeGreaterThan(0)
    await a.locator('#cp-close').click()
    console.log(school,'实景标记、双端上传、私有与待审隔离、审核后附近可见通过')
  } finally {
    db.close()
  }
}
