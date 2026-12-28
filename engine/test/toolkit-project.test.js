import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as T from 'three'
import { loadIndex, selectRows, selectViews, checkIndex, engineStatus, projects, knowledge } from '../toolkit/project.mjs'
import { readModelFiles } from '../src/planAssets.js'
import { buildCampusPlan, inspectCampusPlan } from '../src/construction.js'
import { inspectPassages } from '../toolkit/walk.mjs'
import { monumentGLB } from './fixtures/monument.js'

const temporary = t => {
  const root = mkdtempSync(join(tmpdir(), 'dc-test-'))
  t.after(() => rmSync(root, {recursive:true,force:true}))
  return root
}

const objects = ['west','east'].map(site => ({
  id:site + '/main', kind:'building', name:'教学楼', site, source:'src/plan.js', x:0, z:0,
}))
const views = objects.flatMap(o => [
  {id:o.site + '/door', name:'校门', site:o.site, hash:o.site, objectId:o.id},
  {id:o.site + '/first', name:'一楼', site:o.site, hash:o.site + '/1', floor:1},
  {id:o.site + '/second', name:'二楼', site:o.site, hash:o.site + '/2', floor:2},
])
const index = {objects,views}
test('多校区只在同一局部坐标空间计算距离，机位名重名时拒绝猜测', () => {
  checkIndex(index)
  assert.throws(() => checkIndex({...index,objects:objects.concat(objects[0])}),/重复/)
  assert.throws(() => checkIndex({...index,views:[{...views[0],objectId:'none'}]}),/关联/)
  assert.throws(() => checkIndex({...index,views:[{...views[0],objectId:objects[1].id}]}),/同校区|本校区/)
  assert.throws(() => checkIndex({...index,views:[views[0],{...views[1],hash:views[0].hash}]}),/链接重复/)
  const room = {...objects[0],id:'room',kind:'room',buildingId:objects[1].id}
  assert.throws(() => checkIndex({...index,objects:[...objects,room]}),/建筑/)
  assert.throws(() => checkIndex({...index,objects:[...objects,{...room,buildingId:'room'}]}),/建筑/)
  const query = {x:-3,z:4,radius:5}
  assert.throws(() => selectRows(index,query),/校区/)
  assert.deepEqual(selectRows(index,{...query,site:'east'}).items,[{...objects[1],distance:5}])
  assert.equal(selectRows(index,{...query,site:'east',radius:4}).total,0)
  assert.equal(selectRows(index,{views:true,search:'楼',offset:1,limit:1}).items[0].id,'west/second')
  assert.throws(() => selectViews(index,['校门']),/重名/)
  assert.deepEqual(selectViews(index,['校门','east/2'],'east'),[views[3],views[5]])
  assert.deepEqual(selectViews(index,[],undefined,true),[views[0],views[1],views[3],views[4]])
  assert.throws(() => selectViews(index,['missing'],'west'),/机位/)
})

test('空间索引的定位路径必须指向学校内存在的文件', async t => {
  const root = temporary(t)
  writeFileSync(join(root,'dreamcampus.mjs'), 'export default () => ('+JSON.stringify(index)+')')
  await assert.rejects(loadIndex(root), /plan\.js/)
  mkdirSync(join(root,'src'))
  writeFileSync(join(root,'src/plan.js'), '')
  assert.deepEqual(await loadIndex(root),index)
})

test('学校标识、资料来源、对象引用和资料分类在交接前可校验', t => {
  const root = temporary(t), directory = join(root,'demo')
  mkdirSync(join(directory,'knowledge'),{recursive:true})
  const entry = {id:'demo',name:'示范',directory:'demo'}
  const register = items => writeFileSync(join(root,'schools.json'),JSON.stringify(items))
  register([entry])
  assert.equal(projects(root)[0].id,'demo')
  register([entry,entry])
  assert.throws(() => projects(root),/重复/)
  register([{...entry,directory:'../demo'}])
  assert.throws(() => projects(root),/相对路径/)
  const note = {id:'age', type:'confirmed', text:'年份'}
  const read = fields => {
    writeFileSync(join(directory,'knowledge/campus.json'),JSON.stringify([{...note,...fields}]))
    return knowledge(directory,index)
  }
  assert.throws(() => read({}),/依据/)
  assert.throws(() => read({type:'invented'}),/类别/)
  assert.throws(() => read({type:'designed',objectId:'missing'}),/不存在/)
  assert.throws(() => read({source:'../schools.json'}),/相对路径/)
  writeFileSync(join(directory,'date.txt'),'2016')
  assert.equal(read({source:'date.txt',objectId:'east/main'})[0].id,'age')
})

test('项目版本、根目录链接与各校实际解析必须一致，拒绝旧的单校副本', t => {
  const tmp = temporary(t), root = join(tmp,'project'), dir = join(root,'school')
  const name = '@dreamcampus/engine', version = '1.2.3', local = '../engine'
  const dependencies = {[name]:'file:'+local}
  const key = 'node_modules/' + name
  const lock = {packages:{'':{dependencies},[key]:{resolved:local,link:true},[local]:{name,version}}}
  const write = (folder, file, obj) => {
    mkdirSync(folder,{recursive:true})
    writeFileSync(join(folder,file),JSON.stringify(obj))
  }
  const engine = join(tmp,'engine')
  write(engine,'package.json',{name,version})
  write(engine,'school.schema.json',{})
  write(root,'package.json',{dependencies})
  write(root,'package-lock.json',lock)
  write(dir,'package.json',{})
  assert.throws(() => engineStatus(tmp,root,dir),/尚未链接/)
  mkdirSync(join(root,'node_modules/@dreamcampus'),{recursive:true})
  symlinkSync(engine,join(root,key),'junction')
  assert.deepEqual(engineStatus(tmp,root,dir),{version,source:realpathSync(engine)})
  write(dir,'package.json',{dependencies})
  assert.throws(() => engineStatus(tmp,root,dir),/独立引擎/)
  write(dir,'package.json',{})
  write(join(dir,key),'package.json',{name,version})
  assert.throws(() => engineStatus(tmp,root,dir),/独立引擎/)
  write(engine,'package.json',{name,version:'1.2.4'})
  assert.throws(() => engineStatus(tmp,root,dir),/锁定的引擎版本/)
  lock.packages[key].link = false
  write(root,'package-lock.json',lock)
  assert.throws(() => engineStatus(tmp,root,dir),/锁文件/)
})

test('只内嵌方案引用的本地文件，拒绝跨目录软链接', t => {
  const dir = temporary(t)
  const model = {kind:'model',id:'m',name:'书脊',x:0,z:0,src:'models/书脊.glb'}
  mkdirSync(join(dir,'models'))
  writeFileSync(join(dir,model.src),monumentGLB())
  const files = readModelFiles(dir,{objects:[model,{...model,id:'another'}]})
  assert.deepEqual(Object.keys(files),[model.src])
  assert.deepEqual(files[model.src],Buffer.from(monumentGLB()))
  writeFileSync(join(dir,'outside.glb'),monumentGLB())
  symlinkSync(join(dir,'outside.glb'),join(dir,'models/link.glb'))
  assert.throws(() => readModelFiles(dir,{objects:[{...model,src:'models/link.glb'}]}),/超出/)
})

test('教学楼逐层往返并复验存档，报告堵门坐标及具体建筑', () => {
  const plan = { spawn:{x:0,z:12},objects:[{id:'red',kind:'building',name:'红楼',x:0,z:-8,width:28,depth:14,floors:3}] }
  const inspect = () => inspectPassages(buildCampusPlan(T,plan),inspectCampusPlan(plan))
  assert.equal(inspect()[0].floors,3)
  plan.objects.push({id:'obstacle',kind:'tree',name:'树',x:0,z:-1})
  assert.throws(inspect,/red 通行受阻.*目标.*实际/)
})
