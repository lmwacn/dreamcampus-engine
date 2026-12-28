import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSchool } from './create-school.mjs'

const previous = { id: 'old', name: '原学校', directory: '旧项目', webRoot: 'dist', public: ['data/*.bin'] }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'create-school-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'schools.json')
  writeFileSync(file, JSON.stringify([previous]))
  return { root, file, list: () => JSON.parse(readFileSync(file, 'utf8')) }
}

test('生成标准目录、转义标题并同步 npm 包名、锁文件和名单', t => {
  const { root, list } = fixture(t)
  const name = '第 1 实验中学 <西校区> & $&'
  const entry = createSchool(root, 'west-1', ' ' + name + ' ')
  const school = join(root, 'schools/west-1')
  const read = file => readFileSync(join(school, file), 'utf8')
  assert.deepEqual(entry, { id: 'west-1', name, directory: 'schools/west-1', webRoot: 'dist' })
  assert.deepEqual(list(), [previous, entry])
  assert.ok(read('src/index.html').includes('<title>第 1 实验中学 &lt;西校区&gt; &amp; $&amp;</title>'))
  assert.match(read('src/index.html'), /data-school="west-1"/)
  const pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json'))
  assert.match(read('README.md'), /campus\.sh -school west-1/)
  assert.ok(pkg.scripts.dev && pkg.scripts.test && pkg.scripts.build)
  assert.equal(pkg.name, 'campus-west-1')
  assert.equal(lock.name, pkg.name)
  assert.equal(lock.packages[''].name, pkg.name)
  assert.equal(pkg.dependencies['@dreamcampus/engine'], undefined)
  assert.equal(lock.packages['node_modules/@dreamcampus/engine'], undefined)
  assert.equal(existsSync(join(school, 'vendor')), false)
  assert.deepEqual(JSON.parse(read('src/campus.plan.json')), {spawn:{x:0,z:0},objects:[]})
  assert.deepEqual(JSON.parse(read('knowledge/campus.json')), [])
  assert.equal(existsSync(join(school, 'src/models')), false)
  assert.deepEqual(JSON.parse(read('src/school.json')), {
    $schema: '../../../node_modules/@dreamcampus/engine/school.schema.json',
    latitude:36, north:0, hour:7.4, season:'summer', condition:'sunny',
  })
  assert.match(read('README.md'), /src\/school\.json/)
  for (const item of ['src/main.js', 'src/campus.js', 'tests/campus.test.mjs', 'build.mjs', '.gitignore']) assert.ok(read(item))
  for (const item of ['node_modules', 'dist']) assert.ok(!existsSync(join(school, item)))
  assert.throws(() => createSchool(root, 'west-1', '另一个学校'), /已注册/)
  assert.deepEqual(list(), [previous, entry])
})

test('拒绝非法标识、空名和已有目录，失败时保留原名单和文件', t => {
  const { root, file, list } = fixture(t)
  for (const id of ['old', 'api', 'hall', '../x', 'A2', '1a', 'xx/yy', '', 'a'.repeat(33)]) {
    assert.throws(() => createSchool(root, id, '新学校'))
  }
  assert.throws(() => createSchool(root, 'test', '  '))
  assert.throws(() => createSchool(root, 'test', '第一\n学校'))
  const existing = join(root, 'schools/my-school')
  mkdirSync(existing, { recursive: true })
  writeFileSync(join(existing, 'user.txt'), '请保留')
  assert.throws(() => createSchool(root, 'my-school', '新学校'), { code: 'EEXIST' })
  assert.equal(readFileSync(join(existing, 'user.txt'), 'utf8'), '请保留')
  writeFileSync(file + '.tmp', '另一个命令正在运行')
  assert.throws(() => createSchool(root, 'other', '新学校'), { code: 'EEXIST' })
  assert.equal(readFileSync(file + '.tmp', 'utf8'), '另一个命令正在运行')
  assert.deepEqual(list(), [previous])
})

test('名单格式损坏或学校父目录指向外部时不生成任何学校', t => {
  const { root, file, list } = fixture(t)
  writeFileSync(file, '{}')
  assert.throws(() => createSchool(root, 'west', '学校'), /学校数组/)
  assert.equal(readFileSync(file,'utf8'), '{}')
  writeFileSync(file, JSON.stringify([previous]))
  const other = fixture(t)
  symlinkSync(other.root, join(root,'schools'), 'junction')
  assert.throws(() => createSchool(root, 'west', '学校'), /其他位置/)
  assert.deepEqual(list(),[previous])
  assert.equal(existsSync(join(other.root,'west')), false)
  assert.equal(existsSync(file+'.tmp'), false)
})
