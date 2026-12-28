import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const skip = process.env.DREAMCAMPUS_BROWSER_TEST !== '1'

// 用固定时钟验证短时显示和慢回显，不依赖网络速度及校园模型加载时间。
test('聊天范围、独立草稿、无历史、回显超时与重连', {skip}, async t => {
  const browser = await chromium.launch({channel:'chrome'})
  t.after(()=>browser.close())
  const page = await browser.newPage({viewport:{width:320,height:568}})
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const {pathname} = new URL(route.request().url())
    if (pathname === '/') return route.fulfill({contentType:'text/html',
      body:'<meta charset="utf-8"><link rel="icon" href="data:,"><canvas tabindex="0"></canvas>'})
    if (!/^\/(?:ui|style|chat|photos|photos-style)\.js$/.test(pathname)) return route.abort()
    return route.fulfill({contentType:'text/javascript',path:fileURLToPath(new URL('../src/multiplayer'+pathname,import.meta.url))})
  })
  await page.clock.install()
  await page.goto('http://school.test/')
  await page.evaluate(async ()=>{
    const {createUI}=await import('/ui.js')
    const canvas=document.querySelector('canvas')
    sessionStorage.setItem('dreamcampus.nickname','大厅昵称')
    window.sent=[]
    window.ui=createUI({
      school:'demo', title:'学校', root:document.body, canvas, isActive:()=>true, renderPhotoView(){},
      controls:{ setPaused(value){window.paused=value} }, notify:message=>{throw Error(message)},
    },true,{
      clearSpeech(){}, load(){ui.ready({name:'存档昵称',online:1},false)},
      enter(name){ui.welcome({name},false)},
      send(text,scope){sent.push({text,scope});return true},
    })
    ui.openLogin()
    window.receive=(scope,text,mine=false)=>ui.receive({name:'同学',scope,text,color:'#333'},mine)
  })
  const name=page.locator('#co-name'), text=page.locator('#co-text'), feed=page.locator('#co-feed')
  const school=page.locator('#co-school'), near=page.locator('#co-nearby'), lines=page.locator('.co-update')
  await expect(name).toHaveValue('大厅昵称')
  await name.fill('新昵称')
  await page.click('#co-enter')
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('dreamcampus.nickname')),'新昵称')
  await expect(page.locator('#co-photos')).toBeVisible()
  await page.evaluate(()=>receive('school','实时广播'))
  await expect(lines).toContainText('全校 · 同学')
  await expect(feed).toBeEmpty()
  await page.clock.fastForward(7000)
  await expect(lines).toBeEmpty()
  await page.click('#co-talk')
  await expect(page.locator('#co-chat .co-privacy')).toHaveText('仅显示实时消息。')
  await expect(near).toHaveAttribute('aria-pressed','true')
  await text.fill('附近草稿')
  await school.click()
  await expect(text).toHaveValue('')
  await text.fill('全校草稿')
  await page.evaluate(()=>receive('nearby','不应出现在全校'))
  await expect(feed).toBeEmpty()
  await page.evaluate(()=>receive('school','<b>测试</b>'))
  await expect(feed).toContainText('<b>测试</b>')
  await expect(feed.locator('span b')).toHaveCount(0)
  await page.clock.fastForward(19000)
  await expect(feed).toBeEmpty()
  await page.evaluate(()=>receive('school','当前消息'))
  await near.click()
  await expect(feed).toBeEmpty()
  await expect(text).toHaveValue('附近草稿')
  await school.click()
  await expect(feed).toBeEmpty()
  await expect(text).toHaveValue('全校草稿')
  await text.press('Enter')
  await expect(near).toBeDisabled()
  await page.clock.fastForward(11000)
  await expect(near).toBeEnabled()
  await expect(text).toHaveValue('全校草稿')
  await page.evaluate(()=>{
    receive('school','重连前')
    ui.offline('重连',true)
    ui.welcome({name:'新昵称'},true)
  })
  await expect(feed).toBeEmpty()
  await expect(text).toHaveValue('全校草稿')
  await text.press('Enter')
  assert.deepEqual(await page.evaluate(()=>sent),Array(2).fill({text:'全校草稿',scope:'school'}))
  await page.evaluate(()=>receive('school','全校草稿',true))
  await expect(page.locator('#co-chat')).toBeHidden()
  await expect(lines).toContainText('全校草稿')
  await page.click('#co-talk')
  await expect(lines).toBeEmpty()
  await expect(text).toHaveValue('')
  await page.evaluate(()=>receive('school','关闭前'))
  await page.keyboard.press('Escape')
  await expect(feed).toBeEmpty()
  await page.evaluate(()=>ui.resetChat())
  await page.click('#co-talk')
  await expect(near).toHaveAttribute('aria-pressed','true')
  await expect(text).toHaveValue('')
  await expect(feed).toBeEmpty()
  await page.evaluate(()=>ui.dispose())
  assert.equal(await page.evaluate(()=>window.paused),false)
  assert.deepEqual(errors,[])
})
