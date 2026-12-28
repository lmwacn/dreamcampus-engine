import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { Walker, boxTerrain } from '../src/walker.js'
import { createTrack, movement, poseOf, samePose, makeRoom, distance } from '../src/multiplayer/motion.js'
import { createFollowCamera } from '../src/multiplayer/camera.js'
import { createClient, getSession } from '../src/multiplayer/client.js'
import { arrangeLabels } from '../src/multiplayer/actor.js'

function walker(obstacles=[]) {
  return new Walker({
    terrain: boxTerrain({height:()=>0,contains:()=>true,obstacles}),
    spawn:{x:0,z:0},
  })
}
const scene = 'main/outside'
const pose = {scene,x:0,y:0,z:0,yaw:0,pitch:0,flying:false,action:'idle'}

test('昵称在屏幕边缘可读，重叠时先显示说话的人，不反复测量未变化的标签', () => {
  const tag = (metres,x=.5) => ({
    metres,x,y:.5,speaking:false,tag:{offsetWidth:86,offsetHeight:26,style:{}},
  })
  const four = [tag(1),tag(2),tag(3),tag(4)]
  four[3].speaking = true
  const left=tag(3,0), right=tag(2,1)
  arrangeLabels([...four,left,right],400,600)
  assert.equal(left.tag.style.transform,'translate(5px,274px)')
  assert.equal(right.tag.style.transform,'translate(309px,274px)')
  assert.equal(four[3].tag.style.transform,'translate(157px,274px)')
  assert.equal(four[0].tag.style.transform,'translate(157px,244px)')
  assert.equal(four[2].tag.style.visibility,'hidden')
  left.tag.offsetWidth = 128
  arrangeLabels([left],400,600)
  assert.equal(left.width,86)
  arrangeLabels([left],360,600)
  assert.equal(left.width,128)
})

test('脚底位姿独立于视角，支持坐到桌前、走跑、飞行和跳跃', () => {
  const p = walker()
  assert.deepEqual(poseOf(p,scene,'idle'),pose)
  p.yaw = 2*Math.PI
  p.bob = .02
  assert.ok(samePose(poseOf(p,scene,'idle'),pose))
  p.yaw = 0
  const seat = {x:2.9,y:.32,z:4}
  assert.deepEqual(poseOf(p,scene,'sit',seat),{...pose,...seat,action:'sit'})
  p.tick(.1,{forward:1})
  assert.equal(movement(p,pose,.1),'walk')
  const previous = {...p}
  p.tick(.1,{forward:1,run:true})
  assert.equal(movement(p,previous,.1),'run')
  p.jump()
  assert.equal(movement(p,previous,.1),'jump')
  p.toggle()
  assert.equal(movement(p,previous,.1),'fly')
})

test('时序插值绕最近角度转身，静止后不外推，地图跳转立即定位', () => {
  const start={...pose,yaw:Math.PI-.03}
  const track=createTrack(start,0)
  const next={...start,x:1,yaw:-Math.PI+.03,action:'run'}
  track.push(next,100)
  assert.ok(track.moving)
  const mid=track.sample(160)
  assert.ok(Math.abs(mid.yaw-Math.PI)<1e-7)
  assert.equal(mid.x,.5)
  assert.equal(track.sample(211).x,1)
  assert.equal(track.moving,false)
  track.push(next,800)
  assert.equal(track.sample(1000).action,'idle')
  track.push({...next,x:1.3},1100)
  assert.equal(track.sample(1160).x,1.15)
  track.push({...next,x:10,action:'sit'},1200)
  assert.equal(track.sample(1200).x,10)
  assert.equal(track.sample(5000).action,'sit')
})

test('多名访客同帧进校时避免重叠，探路失败不移动，不穿透碰撞墙', () => {
  const blocked=walker([{x:0,z:0,w:3,h:4,d:3}])
  assert.equal(makeRoom(blocked,[pose],()=>true,'b'),false)
  assert.equal(blocked.x,0)
  const p=walker()
  assert.equal(makeRoom(p,[],()=>true,'a'),false)
  assert.equal(makeRoom(p,[pose],()=>false,'a'),false)
  const wall=walker([{x:0,z:-.6,w:9,h:4,d:.4}])
  assert.equal(makeRoom(wall,[pose],()=>true,'a'),true)
  assert.ok(wall.z>-.2)
  const cohort = Array.from({length:50},(_,i)=>({...pose,id:String(i).padStart(2,'0')}))
  const placed = [pose]
  for (const me of cohort.slice(1)) {
    const player = walker()
    assert.ok(makeRoom(player,cohort.filter(p=>p!==me),()=>true,me.id))
    const position=poseOf(player,scene,'idle')
    assert.ok(placed.every(p=>distance(p,position)>.84))
    placed.push(position)
  }
})

test('第三人称只移动相机，遇墙立即收近，离开墙后平稳复位，过近可回到眼睛位置', () => {
  const camera = new T.PerspectiveCamera(58,1.6,.1,500)
  let wall = 10
  const follow = createFollowCamera(T,(_,end)=>end.z < wall)
  assert.ok(follow.apply(camera,pose,1))
  const original=camera.position.clone()
  assert.ok(original.z>3 && original.y>1.7)
  wall=1.8
  assert.ok(follow.apply(camera,pose,17))
  assert.ok(camera.position.z<1.8)
  wall=10
  follow.apply(camera,pose,33)
  assert.ok(follow.moving && camera.position.z<original.z)
  follow.apply(camera,pose,1200)
  assert.ok(!follow.moving && camera.position.equals(original))
  wall=.35
  camera.position.set(0,1.65,0)
  assert.equal(follow.apply(camera,pose,1300),false)
  assert.equal(camera.position.y,1.65)
  follow.reset()
  wall=10
  follow.apply(camera,{...pose,yaw:Math.PI/2},1400)
  assert.ok(camera.position.x < -3)
  assert.equal(pose.yaw,0)
})

test('只发送变化的位姿，改名拒绝不掉线，换场景后丢弃旧快照，挂起可重新入场', async t => {
  const previous = Object.getOwnPropertyDescriptors(globalThis)
  const sockets=[], got=[], errors=[]
  let here = pose
  class Socket {
    static OPEN=1
    readyState=1
    bufferedAmount=0
    sent=[]
    constructor(url) {
      assert.equal(url.href,'wss://school.test/api/ws?school=test')
      sockets.push(this)
    }
    send(data) { this.sent.push(JSON.parse(data)) }
    emit(data) { this.onmessage({data:JSON.stringify(data)}) }
    close() { this.readyState=3; this.onclose?.() }
  }
  globalThis.location = new URL('https://school.test/test/')
  globalThis.WebSocket = Socket
  const client = createClient({
    school:'test',pose:()=>here,welcome:m=>got.push(m.name),renamed:m=>got.push(m.name),
    state:m=>got.push(m.scene),chat:m=>got.push(m.text),
    error:(message,code)=>errors.push(code),offline:(message,retry)=>errors.push(retry),
  })
  t.after(()=>{
    client.dispose()
    for(const key of ['location','WebSocket']) {
      if(previous[key]) Object.defineProperty(globalThis,key,previous[key])
      else delete globalThis[key]
    }
  })
  await client.connect('阿星')
  client.suspend()
  assert.deepEqual(errors,[false])
  await client.connect('阿星')
  const s=sockets.at(-1)
  s.onopen()
  s.emit({type:'welcome',name:'阿星'})
  const now=performance.now()
  client.update(now+200)
  assert.equal(s.sent.length,1)
  here={...pose,x:1}
  client.update(now+210)
  here={...here,x:2}
  client.update(now+218)
  assert.equal(s.sent.length,2)
  assert.ok(client.rename('同学'))
  s.emit({type:'error',code:'name',message:'输入不合法'})
  assert.equal(errors.at(-1),'name')
  assert.ok(client.rename('老同学'))
  s.emit({type:'renamed',name:'老同学'})
  here={...here,scene:'main/inside/tower/3'}
  client.travel()
  assert.equal(client.send('不能省略范围'),false)
  assert.equal(client.send('未定义的范围','all'),false)
  assert.ok(client.send('到了','nearby'))
  assert.deepEqual(s.sent.slice(-2).map(p=>p.type),['travel','chat'])
  assert.deepEqual(s.sent.at(-1),{type:'chat',scene:here.scene,scope:'nearby',text:'到了'})
  assert.ok(client.send('在哪儿集合？','school'))
  assert.deepEqual(s.sent.at(-1),{type:'chat',scene:here.scene,scope:'school',text:'在哪儿集合？'})
  s.emit({type:'state',scene})
  s.emit({type:'chat',scene,scope:'nearby',text:'旧楼的消息'})
  s.emit({type:'chat',scene:here.scene,scope:'unknown',text:'未知范围'})
  s.emit({type:'chat',scene:here.scene,scope:'nearby',text:'同一层'})
  s.emit({type:'chat',scene,scope:'school',text:'操场见'})
  s.emit({type:'state',scene:here.scene})
  assert.deepEqual(got,['阿星','老同学','同一层','操场见',here.scene])
  s.emit({type:'error',code:'position',message:'切换太快'})
  client.update(now+3000)
  assert.equal(s.sent.at(-1).type,'travel')
  s.bufferedAmount=65536
  assert.equal(client.send('未发出','nearby'),false)
  client.dispose()
  assert.equal(client.send('已退出','school'),false)
  assert.equal(sockets.length,2)
})

test('访客会话包含可校准的服务端时间，缺少时间时不播发本地猜测值',async t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window')
  globalThis.window=new EventTarget()
  t.after(()=>{
    if(previous) Object.defineProperty(globalThis,'window',previous)
    else delete globalThis.window
  })
  const events=[]
  window.addEventListener('campus:time',e=>events.push(e.detail))
  let session={serverTime:1781234567123,name:'阿星'}
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'/api/session?school=test')
    return Response.json(session)
  })
  assert.deepEqual(await getSession('test'),session)
  assert.deepEqual(events,[session.serverTime])
  session={name:'阿星'}
  await assert.rejects(getSession('test'),/校园时间/)
  assert.equal(events.length,1)
})
