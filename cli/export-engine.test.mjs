import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('分发包只有引擎，支持中文路径、命令入口与独立建校', t => {
  const root = fileURLToPath(new URL('../',import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'dreamcampus-release-'))
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  const target = join(dir, '引擎.zip')
  const pack = () => execFileSync(process.execPath, [join(root,'cli/export-engine.mjs'),target], {stdio:'pipe'})
  pack()
  const original = readFileSync(target)
  assert.throws(pack,/EEXIST/)
  assert.deepEqual(readFileSync(target),original)
  const {version} = JSON.parse(execFileSync('git',['show','HEAD:engine/package.json'],{cwd:root}))
  const files = execFileSync('unzip',['-Z1',target],{encoding:'utf8'}).trim().split('\n')
  for (const file of files) {
    assert.doesNotMatch(file, /\/(schools\.json|examples?|starter|schools|vendor|node_modules|reports|dist|test|fixtures)(\/|$)|\.(db|glb|tgz)$|_test\.go$/)
  }
  const env = {...process.env}
  delete env.DREAMCAMPUS_PROJECT
  delete env.DREAMCAMPUS_HOME
  function verify(method, args) {
    const dest = join(dir, method)
    execFileSync(method,[...args,dest])
    const engine = join(dest,'dreamcampus-engine-'+version)
    for (const name of ['LICENSE','NOTICE','engine/docs/环境接入.md','docs/学校接入指南.md','engine/school.schema.json']) {
      const committed = execFileSync('git',['show','HEAD:'+name],{cwd:root})
      assert.deepEqual(readFileSync(join(engine,name)),committed)
    }
    if (process.platform !== 'win32')
      for (const file of ['campus.sh','dreamcampus']) assert.ok(statSync(join(engine,file)).mode & 0o100)
    const run = (...args) => execFileSync(process.execPath,['cli/dreamcampus.mjs',...args],{cwd:engine,env,stdio:'pipe'})
    assert.equal(JSON.parse(run('info')).project,null)
    assert.ok(JSON.parse(run('assets')).some(v=>v.id==='building'))
    assert.throws(()=>run('create','no','测试'),/独立项目/)
    const project = join(dest,'空白 项目')
    run('init',project)
    const cli = (...args) => JSON.parse(execFileSync(process.execPath,['scripts/dreamcampus.mjs',...args],{cwd:project,env}))
    assert.deepEqual(cli('schools'),[])
    cli('create','first','测试')
    assert.equal(cli('inspect','first').total,0)
    assert.equal(existsSync(join(engine,'schools.json')),false)
    assert.equal(existsSync(join(engine,'schools')),false)
  }
  verify('unzip',['-q',target,'-d'])
  if (process.platform === 'darwin') verify('ditto',['-x','-k',target])
})
