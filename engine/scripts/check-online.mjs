// 构建学校后运行。使用临时数据库和随机回环端口，不连接或改动日常使用的服务。
import { chromium, expect } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { inspectCampusPlan } from '../src/construction.js'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import assert from 'node:assert/strict'

const home = fileURLToPath(new URL('../../',import.meta.url))
if (!process.env.DREAMCAMPUS_PROJECT) throw Error('请从项目目录执行 ./dreamcampus verify --online，或指定 DREAMCAMPUS_PROJECT')
const root = resolve(process.env.DREAMCAMPUS_PROJECT)
const registered = JSON.parse(await readFile(join(root,'schools.json'),'utf8'))
const args = process.argv.slice(2)
const tmp = await mkdtemp(join(tmpdir(),'campus-online-'))
const cwd = join(home,'server')
const exe = join(tmp,'server')
const routeFile = join(root, 'scripts/online-routes.json')
const routes = existsSync(routeFile) ? JSON.parse(await readFile(routeFile, 'utf8')) : {}
const selected = args.length ? args : registered.map(s=>s.id)
const timeout = 60000
const errors=[]
let server, browser, url
async function start(){
  const addr = url ? new URL(url).host : '127.0.0.1:0'
  const only = selected.length === 1 ? ['-school', selected[0]] : []
  server=spawn(exe,['-db',join(tmp,'test.db'),'-addr',addr,'-root',root,...only],{cwd})
  let log=''
  await new Promise((resolve,reject)=>{
    server.stderr.on('data',line=>{
      log+=line
      const match=log.match(/http:\/\/127\.0\.0\.1:\d+/)
      if(match){url=match[0];resolve()}
    })
    server.once('error',reject)
    server.once('exit',()=>reject(Error(log)))
  })
}
async function stop(){
  if (!server || server.exitCode!==null) return
  const stopped=once(server,'exit')
  server.kill('SIGTERM')
  const [code]=await stopped
  assert.equal(code,0)
}
async function count(school,n) {
  await expect.poll(async()=> (await (await fetch(url+'/api/online')).json())[school],{timeout:12000}).toBe(n)
}
function nick(page,who) {return page.locator('.co-nick').filter({hasText:who})}
function inspect(page) {
  const data={sent:[],received:[]}
  page.on('websocket',ws=>{
    for(const [event,key] of [['framesent','sent'],['framereceived','received']]){
      ws.on(event,e=>data[key].push(JSON.parse(e.payload)))
    }
  })
  page.on('pageerror',e=>errors.push(e.stack))
  page.on('console',m=>{
    if(m.type()==='error' && !/ERR_CONNECTION_REFUSED|Failed to fetch|WebSocket connection/.test(m.text())) errors.push(m.text().slice(-500))
  })
  page.setDefaultTimeout(timeout)
  return data
}
async function joinPage(school,name,mobile=false) {
  const page=await browser.newPage({
    viewport:mobile?{width:390,height:844}:{width:1080,height:720},
    isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce',
  })
  const data=inspect(page)
  await page.goto(url)
  await expect(page.locator('[data-school="'+school+'"]')).toHaveText(mobile?'1 人在线':'0 人在线',{timeout})
  if(mobile){
    await page.locator('#profileButton').tap()
    await page.locator('#name').fill(name)
    await page.locator('#name').press('Enter')
    await expect(page.locator('#profile')).toBeHidden()
    await expect(page.locator('#profileButton')).toBeFocused()
    await expect(page.locator('#profileButton')).toHaveCSS('outline-style','none')
  }
  await page.locator('a[href="/'+school+'/"]').click()
  const field=page.locator('#co-name')
  await field.waitFor()
  if(mobile) await expect(field).toHaveValue(name)
  if(!mobile){
    await field.fill('          ')
    await page.locator('#co-enter').click()
    await expect(page.locator('#co-login .co-error')).not.toBeEmpty()
    assert.equal(data.sent.length,0)
  }
  await field.fill(name)
  await page.locator('#co-enter').click()
  await page.locator('#co-login').waitFor({state:'hidden'})
  await expect.poll(()=>data.received.find(m=>m.type==='welcome')?.name,{timeout}).toBe(name)
  return {page,...data}
}
async function say(page,message,scope='nearby') {
  await page.locator('#co-talk').click()
  await page.locator('#co-'+scope).click()
  await expect(page.locator('#co-'+scope)).toHaveAttribute('aria-pressed','true')
  await page.fill('#co-text',message)
  await page.locator('#co-text').press('Enter')
  await expect(page.locator('#co-chat')).toBeHidden({timeout})
}
async function point(guest,hash,scene){
  // 同一校区的两处室外机位共用 scene。等本次跳转的坐标，避免沿用上次入场前的消息。
  const before=guest.sent.length
  await guest.page.evaluate(value=>{location.hash=value},hash)
  const lastTravel=()=>guest.sent.slice(before).findLast(p=>p.type==='travel')
  await expect.poll(()=>lastTravel()?.scene,{timeout}).toBe(scene)
  return lastTravel()
}
async function checkTouchLayout(page) {
  for(const [width,height] of [[320,568],[568,256],[844,390],[390,844]]) {
    await page.setViewportSize({width,height})
    await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,[width,height])
    const blocked=await page.evaluate(()=>{
      const visible=Array.from(document.querySelectorAll('.co-tools button,#map,#stick,#fly,#up,#photo,#lens button,#time,#help,#sun'))
      return visible.filter(button=>{
        const rect=button.getBoundingClientRect()
        return rect.width && rect.height && !button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))
      }).map(button=>button.id)
    })
    assert.deepEqual(blocked,[],width+'×'+height+' 触屏按钮应可点击')
  }
}
async function checkDoor(guest, {start, outdoor, inside}) {
  const {page}=guest
  await page.locator('#co-view').click()
  await expect(page.locator('#co-view')).toHaveAttribute('aria-pressed','true')
  await point(guest,start,outdoor)
  for(const [key,scene] of [['w',inside],['s',outdoor]]){
    await page.keyboard.down(key)
    try{
      await expect.poll(()=>guest.sent.findLast(m=>m.type==='travel')?.scene,{timeout}).toBe(scene)
    }finally{await page.keyboard.up(key)}
    await expect(page.locator('#co-view')).toHaveAttribute('aria-pressed','true')
  }
  console.log('第三人称步行进出建筑、校区和场景切换通过')
}
// 只渲染一次完整校园。另一浏览器会话模拟 49 个标签页，各有独立的连接和显示名。
async function checkCrowd(guest, school, home, room) {
  const {page}=guest
  const bots=await browser.newPage()
  try {
    const pose=await point(guest,home,room)
    await bots.goto(url+'/api/session?school='+school)
    await bots.evaluate(({start, school})=>{
      const c=Math.cos(start.yaw),s=Math.sin(start.yaw)
      window.guests=Array.from({length:49},(_,i)=>{
        const socket=new WebSocket('ws://'+location.host+'/api/ws?school='+school)
        const ahead=5+Math.floor(i/7)*1.3,side=(i%7-3)*1.1
        const pos={...start,name:'同学'+(i+1),yaw:start.yaw+Math.PI,action:'idle',
          x:start.x+s*ahead+c*side,z:start.z-c*ahead+s*side}
        socket.onopen=()=>socket.send(JSON.stringify({...pos,type:'join'}))
        return {socket,pos}
      })
    },{start:pose,school})
    const tags=page.locator('.co-tag')
    await count(school,50)
    await expect(tags).toHaveCount(49,{timeout})
    await expect(page.locator('#co-status')).toHaveText('50 人在线',{timeout})
    await bots.evaluate(()=>{
      const {socket,pos}=window.guests[3]
      socket.send(JSON.stringify({...pos,type:'move',action:'wave'}))
      socket.send(JSON.stringify({type:'chat',scope:'nearby',text:'集合啦',scene:pos.scene}))
    })
    const waving=page.locator('.co-tag[data-action="wave"]')
    await expect(waving.locator('.co-nick')).toHaveText('同学4',{timeout})
    await expect(waving.locator('.co-bubble')).toBeVisible({timeout})
    const visible=await page.locator('.co-tag:visible').evaluateAll(tags=>tags.map(t=>t.getBoundingClientRect().toJSON()))
    assert.ok(visible.length>1)
    for (const [i,a] of visible.entries()) {
      assert.ok(!visible.slice(i+1).some(b=>a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom),
        '拥挤时可见昵称不应相互遮挡')
    }
    for(const dx of [125,0]) {
      await bots.evaluate(dx=>{
        for (const {socket,pos} of window.guests) socket.send(JSON.stringify({...pos,type:'travel',x:pos.x+dx}))
      },dx)
      await expect(tags).toHaveCount(dx?0:49,{timeout})
      await expect(page.locator('#co-status')).toHaveText('50 人在线',{timeout})
    }
    console.log('真实校园与 49 个模拟玩家，昵称避让、挥手、气泡、百米可见范围进出通过')
  }finally{await bots.close()}
  await count(school,1)
  await expect(page.locator('.co-tag')).toHaveCount(0,{timeout})
}

async function checkResume(a,school,save) {
  const countBefore=a.sent.filter(m=>m.type==='join').length
  await a.page.goto(url)
  await count(school,0)
  await a.page.locator('a[href="/'+school+'/"]').click()
  await a.page.locator('#co-login').waitFor()
  await expect(a.page.locator('#co-name')).toHaveValue('小明',{timeout})
  await expect(a.page.locator('#co-resume')).toBeChecked({timeout})
  await a.page.locator('#co-enter').click()
  await expect.poll(()=>a.sent.filter(m=>m.type==='join').length,{timeout}).toBe(countBefore+1)
  await expect(a.page.locator('#co-status')).toHaveText('1 人在线',{timeout})
  const restore=a.sent.findLast(m=>m.type==='join')
  assert.equal(restore.scene,save.scene)
  assert.ok(Math.hypot(restore.x-save.x,restore.z-save.z,restore.y-save.y)<.04,'存档位置应一致')
  await expect(a.page.locator('#co-feed')).toBeEmpty()
}

async function check(school) {
  const route = Object.hasOwn(routes,school) && routes[school]
  if (route && !registered.some(s=>s.id===school && s.directory===route.directory))
    throw Error('联机测试路线与登记的学校目录不匹配 ' + school)
  const a=await joinPage(school,'小明')
  const b=await joinPage(school,'小雨',true)
  try{
    await count(school,2)
    const room=a.sent[0].scene
    await expect(a.page.locator('#co-status')).toHaveText('2 人在线',{timeout})
    await expect.poll(()=>b.sent.some(m=>m.type==='travel'),{timeout}).toBe(true)
    await expect(nick(a.page,'小雨')).toBeVisible({timeout})
    await expect(nick(b.page,'小明')).toBeVisible({timeout})
    await expect(nick(a.page,'小明')).toHaveCount(0)
    const firstTag = await nick(a.page,'小雨').boundingBox()
    assert.ok(firstTag.y>100 && firstTag.y<550, '第一人称下站位应能看清来访者')
    await a.page.keyboard.press('v')
    await b.page.locator('#co-view').tap()
    await expect(nick(a.page,'小明')).toBeVisible({timeout})
    await expect(nick(b.page,'小雨')).toBeVisible({timeout})
    await a.page.keyboard.press('g')
    const remote = nick(b.page,'小明').locator('..')
    await expect(remote).toHaveAttribute('data-action','wave',{timeout})
    await a.page.keyboard.press('f')
    await expect(remote).toHaveAttribute('data-action','fly',{timeout})
    await a.page.keyboard.press('f')
    await expect(remote).toHaveAttribute('data-action','idle',{timeout})
    await a.page.keyboard.press('x')
    await expect(remote).toHaveAttribute('data-action','sit',{timeout})
    await a.page.keyboard.down('w')
    await expect(remote).toHaveAttribute('data-action','walk',{timeout})
    await a.page.keyboard.press('g')
    await expect(a.page.locator('#co-wave')).toHaveAttribute('aria-pressed','false')
    await a.page.keyboard.down('Shift')
    await expect(remote).toHaveAttribute('data-action','run',{timeout})
    await a.page.keyboard.up('w')
    await a.page.keyboard.up('Shift')
    await expect(remote).toHaveAttribute('data-action','idle',{timeout})
    const mark=a.sent.length
    await a.page.keyboard.press('Space')
    await a.page.keyboard.press('Enter')
    await expect.poll(()=>a.sent.slice(mark).some(p=>p.action==='jump'),{timeout}).toBe(true)
    await expect.poll(()=>a.sent.at(-1).action,{timeout}).toBe('idle')
    console.log(school,'双端入场、分散站位、视角切换、挥手、飞行与降落、坐下、走跑和跳跃通过')
    await expect(a.page.locator('#co-text')).toBeFocused({timeout})
    const msg='一起走 <b>WASD</b> vgx'
    await a.page.keyboard.type('wasdfgxv')
    await a.page.fill('#co-text',msg)
    await a.page.keyboard.press('Enter')
    await expect(b.page.locator('.co-update')).toContainText(msg,{timeout})
    await expect(b.page.locator('#co-feed')).toBeEmpty()
    assert.equal(a.sent.findLast(p=>p.type==='chat').scope,'nearby')
    await expect(remote.locator('.co-bubble')).toHaveText(msg,{timeout})
    assert.equal(await remote.locator('.co-bubble b').count(),0)
    await expect(a.page.locator('#co-view')).toHaveAttribute('aria-pressed','true')
    assert.equal(a.sent.findLast(m=>m.action)?.flying,false)
    await b.page.locator('#co-talk').tap()
    await expect(b.page.locator('#co-feed')).toBeEmpty()
    await expect(b.page.locator('.co-update')).toBeEmpty()
    await b.page.fill('#co-text','附近的草稿')
    await b.page.locator('#co-school').tap()
    await expect(b.page.locator('#co-text')).toHaveValue('')
    await b.page.locator('#co-nearby').tap()
    await expect(b.page.locator('#co-text')).toHaveValue('附近的草稿')
    const invalid='等我\u200b一下'
    await b.page.fill('#co-text',invalid)
    await b.page.locator('#co-text').press('Enter')
    await expect(b.page.locator('#co-chat .co-error')).toContainText('可见字符',{timeout})
    await expect(b.page.locator('#co-text')).toHaveValue(invalid)
    await b.page.fill('#co-text','收到了')
    await b.page.locator('#co-text').press('Enter')
    await expect(b.page.locator('#co-chat')).toBeHidden({timeout})
    await expect(b.page.locator('#co-text')).toHaveValue('')
    await expect(a.page.locator('.co-update')).toContainText('收到了',{timeout})
    await b.page.locator('#co-status').click()
    await b.page.fill('#co-name','\u200b')
    await b.page.locator('#co-enter').click()
    await expect(b.page.locator('#co-login .co-error')).not.toBeEmpty({timeout})
    await b.page.fill('#co-name','小雪')
    await b.page.locator('#co-enter').click()
    await expect(nick(a.page,'小雪')).toHaveCount(1,{timeout})
    assert.equal(b.received.filter(m=>m.type==='welcome').length,1)
    console.log(school,'输入与动作互不干扰、昵称校验、原地改名、双向聊天、文字转义和气泡通过')
    if (route?.photos) {
      const {checkPhotos}=await import('./check-online-photos.mjs')
      await checkPhotos(a.page,b.page,school,join(tmp,'test.db'))
    }
    if (route) {
      const {hash,inside} = route
      await point(a,hash,inside)
      await expect(nick(b.page,'小明')).toHaveCount(0,{timeout})
      await say(b.page,'楼外')
      await expect(b.page.locator('.co-update')).toContainText('楼外',{timeout})
      assert.ok(!a.received.some(m=>m.type==='chat' && m.text==='楼外'))
      await a.page.locator('#co-talk').click()
      await a.page.locator('#co-school').click()
      await say(b.page,'跨楼层集合','school')
      await expect(a.page.locator('#co-feed')).toContainText('跨楼层集合',{timeout})
      await a.page.locator('#co-nearby').click()
      await a.page.locator('#co-school').click()
      await expect(a.page.locator('#co-feed')).toBeEmpty()
      await a.page.locator('#co-close').click()
      await a.page.locator('#co-talk').click()
      await expect(a.page.locator('#co-feed')).toBeEmpty()
      await a.page.locator('#co-close').click()
      console.log(school,'全校跨场景消息、切换频道及重新打开不回放通过')
      await point(b,hash,inside)
      await expect(nick(a.page,'小雪')).toHaveCount(1,{timeout})
      await expect.poll(()=>{
        const first=a.sent.findLast(p=>p.type==='travel')
        const second=b.sent.findLast(p=>p.type==='travel')
        return Math.hypot(first.x-second.x,first.z-second.z)
      },{timeout,message:'在同一室内机位集合时应自动错开'}).toBeGreaterThan(.84)
      await say(a.page,'进楼啦')
      await expect(b.page.locator('.co-update')).toContainText('进楼啦',{timeout})
      console.log(school,'室内外隔离与同点重聚通过')
    }
    const save = a.sent.findLast(m=>m.action)
    if(route?.reconnect){
      await a.page.keyboard.press('Enter')
      await a.page.fill('#co-text','草稿还在')
      await b.page.locator('#co-status').click()
      await b.page.fill('#co-name','未提交的昵称')
      await stop()
      await expect(a.page.locator('#co-status')).toHaveText('重连中…',{timeout})
      await expect(b.page.locator('#co-login .co-error')).toContainText('重连',{timeout})
      await start()
      await count(school,2)
      await expect(a.page.locator('#co-status')).toHaveText('2 人在线',{timeout})
      await expect(a.page.locator('#co-chat .co-error')).toBeEmpty()
      await expect(a.page.locator('#co-text')).toHaveValue('草稿还在')
      await expect(b.page.locator('#co-login')).toBeVisible()
      await expect(b.page.locator('#co-name')).toHaveValue('未提交的昵称')
      await expect(b.page.locator('#co-login .co-error')).toBeEmpty()
      await b.page.keyboard.press('Escape')
      await a.page.locator('#co-text').press('Enter')
      await expect(b.page.locator('.co-update')).toContainText('草稿还在',{timeout})
      await say(b.page,'重连成功')
      await expect(a.page.locator('.co-update')).toContainText('重连成功',{timeout})
      console.log('服务器真实停止、重启、会话恢复、重新聊天通过')
    }
    if (route) await point(b,route.home,room)
    await checkTouchLayout(b.page)
    await b.page.locator('#co-status').click()
    await b.page.locator('#co-alone').click()
    await count(school,1)
    await expect(b.page.locator('#co-status')).toHaveText('加入联机',{timeout})
    await b.page.close()
    await checkResume(a,school,save)
    // 通过本校可分享的室外链接再次入场，检验扩展边界中的存档与校区标识。
    for (const {hash,scene,x,z} of route?.exterior ?? []) {
      const pose=await point(a,hash,scene)
      assert.ok(Math.hypot(pose.x-x,pose.z-z)<.2,hash+' 未抵达指定位置')
      await checkResume(a,school,pose)
      console.log(school,hash,'校外存档恢复通过')
    }
    if(route?.door)await checkDoor(a,route.door)
    if(route?.crowd)await checkCrowd(a,school,route.home,room)
    const directory = registered.find(s => s.id === school)?.directory
    if (directory) {
      const planFile = join(root, directory, 'src/campus.plan.json')
      if (existsSync(planFile)) {
        const plan = JSON.parse(await readFile(planFile, 'utf8'))
        const view = inspectCampusPlan(plan).views.findLast(v => v.floor)
        if (view) {
          await a.page.goto(url)
          await count(school,0)
          await a.page.goto(url+'/'+school+'/#'+view.hash)
          await a.page.locator('#co-login').waitFor()
          await expect(a.page.locator('#co-resume')).toBeHidden({timeout})
          await a.page.locator('#co-enter').click()
          await expect.poll(()=>a.sent.findLast(p=>p.type==='join')?.scene,{timeout})
            .toBe(view.site+'/inside/'+view.objectId+'/'+view.floor)
          console.log(school,'指定楼层链接优先于已保存的位置')
        }
      }
    }
    assert.ok(!a.received.some(m=>m.type==='error'), JSON.stringify(a.received.filter(m=>m.type==='error')))
    assert.deepEqual(b.received.filter(m=>m.type==='error').map(m=>m.code),['chat','name'])
    assert.deepEqual(errors,[])
    console.log(school,'小屏布局、单人退出及昵称和位置恢复通过')
  }catch(err){
    console.error(school,'错误',errors,'最近的消息',a.sent.slice(-5),b.sent.slice(-5))
    throw err
  }finally{
    await Promise.all([a.page.close(),b.page.close()])
  }
  await count(school,0)
}
try {
  if (!selected.length) throw Error('项目还没有注册学校')
  for (const id of selected) {
    if (!registered.some(s=>s.id===id)) throw Error('尚未注册学校 '+id)
  }
  execFileSync('go',['build','-o',exe,'.'],{cwd,stdio:'inherit'})
  await start()
  browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--disable-background-timer-throttling',
    '--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']})
  for(const school of selected) await check(school)
}finally{
  await browser?.close()
  await stop()
  await rm(tmp,{recursive:true,force:true})
}
