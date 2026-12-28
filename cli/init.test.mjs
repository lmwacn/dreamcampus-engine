import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, writeFileSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { initWorkspace } from './init.mjs'

test('从不同工作目录建校，各校只解析项目根目录的引擎源码链接', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dreamcampus-'))
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  const home = fileURLToPath(new URL('../', import.meta.url))
  assert.equal(existsSync(join(home,'schools.json')),false)
  assert.throws(() => initWorkspace(join(home, 'nested')), /引擎目录之外/)
  const alias = join(dir,'别名')
  symlinkSync(dir, alias, 'junction')
  const root = join(alias,'独立 项目')
  initWorkspace(root)
  assert.throws(() => initWorkspace(root), { code:'EEXIST' })
  const env = {...process.env}
  delete env.DREAMCAMPUS_HOME
  delete env.DREAMCAMPUS_PROJECT
  const cli = (...args) => JSON.parse(execFileSync(process.execPath,
    [join(root,'scripts/dreamcampus.mjs'), ...args], {cwd:dir,env}))
  const read = name => readFileSync(join(root,name),'utf8')
  assert.ok(existsSync(join(root,'.agents/skills/dreamcampus/SKILL.md')))
  assert.deepEqual(cli('schools'),[])
  const info = cli('info')
  assert.equal(realpathSync(info.home),realpathSync(home))
  assert.equal(realpathSync(info.project),realpathSync(root))
  assert.ok(existsSync(info.skill))
  const name = '@dreamcampus/engine'
  const pkg = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json')).packages
  const source = realpathSync(join(home,'engine'))
  const spec = pkg.dependencies[name]
  assert.equal(lock[''].dependencies[name],spec)
  assert.equal(lock['node_modules/'+name].link,true)
  assert.equal(lock[spec.slice(5)].version,info.version)
  assert.equal(realpathSync(join(root,'node_modules',name)),source)
  for (const id of ['first','second']) {
    const {directory} = cli('create',id,'校园')
    assert.ok(!read(directory+'/package.json').includes(name))
    assert.ok(!read(directory+'/package-lock.json').includes(name))
    assert.equal(cli('inspect',id).total,0)
    assert.deepEqual(cli('views',id).items.map(v=>v.id),['spawn'])
    const config = JSON.parse(read(directory+'/src/school.json'))
    assert.equal(realpathSync(join(root,directory,'src',config.$schema)),join(source,'school.schema.json'))
  }
  assert.deepEqual(cli('schools').map(s=>s.id),['first','second'])
  assert.deepEqual(cli('upgrade'),{version:info.version,source})
  assert.equal(existsSync(join(home,'schools.json')),false)
})

test('独立项目生成器不改已有目录和文件，参数错误不会开始安装', t => {
  const dest = mkdtempSync(join(tmpdir(), 'preserve-campus-'))
  t.after(() => rmSync(dest, { recursive: true, force: true }))
  const name = join(dest, 'school.json')
  writeFileSync(name, 'existing')
  const command = fileURLToPath(new URL('./dreamcampus.mjs', import.meta.url))
  const create = (...args) => execFileSync(process.execPath, [command, 'init', ...args], { stdio: 'pipe' })
  assert.throws(() => create(dest), /EEXIST/)
  assert.throws(() => create(name), /EEXIST/)
  assert.throws(() => create(), /init 需要/)
  assert.throws(() => create(' '), /init 需要/)
  assert.deepEqual(readdirSync(dest), ['school.json'])
  assert.equal(readFileSync(name, 'utf8'), 'existing')
})
