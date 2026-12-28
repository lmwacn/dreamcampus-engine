import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateSchoolEnvironment } from '../engine/src/outdoors.js'
import { generateFiles, requireExternalProject } from './init.mjs'

const read = file => readFileSync(file, 'utf8')
const json = data => JSON.stringify(data, null, 2) + '\n'
const escapeTitle = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

// 只生成通用代码、空地与出生点。建筑、机位、模型和资料由项目创建者提供。
function writeSchool(target, {id, name}) {
  const lock = JSON.parse(read(new URL('scaffold/dependencies.json', import.meta.url)))
  const app = lock.packages['']
  app.name = lock.name = 'campus-' + id
  const pkg = {
    name: app.name, private: true, type: 'module',
    scripts: { dev:'node build.mjs --serve', build:'node build.mjs', pretest:'npm run build', test:'node --test' },
    dependencies: app.dependencies, devDependencies: app.devDependencies,
  }
  const config = { $schema:'../../../node_modules/@dreamcampus/engine/school.schema.json',
    latitude:36, north:0, hour:7.4, season:'summer', condition:'sunny' }
  validateSchoolEnvironment(config)
  const html = read(new URL('scaffold/page.html.in', import.meta.url))
    .replace('{{ID}}', () => id).replace('{{TITLE}}', () => escapeTitle(name))
  generateFiles(target, {
    'build.mjs':'build.mjs', 'main.js':'src/main.js', 'campus.js':'src/campus.js',
    'plan-files.js':'src/plan-files.js', 'campus.test.mjs':'tests/campus.test.mjs',
    'environment.test.mjs':'tests/environment.test.mjs',
  })
  mkdirSync(join(target,'knowledge'))
  writeFileSync(join(target,'package.json'), json(pkg))
  writeFileSync(join(target,'package-lock.json'), json(lock))
  writeFileSync(join(target,'src/index.html'), html)
  writeFileSync(join(target,'src/school.json'), json(config))
  writeFileSync(join(target,'src/campus.plan.json'), json({spawn:{x:0,z:0},objects:[]}))
  writeFileSync(join(target,'knowledge/campus.json'), '[]\n')
  writeFileSync(join(target,'.gitignore'), 'node_modules/\ndist/\n')
  writeFileSync(join(target,'README.md'), [
    '# 校园漫游 · ' + id, '',
    '本校使用造梦校园引擎（DreamCampus Engine）。初始场地为空。', '',
    '在 `src/campus.plan.json` 填写布局，在 `src/school.json` 设置真实纬度、方向和气候。',
    '模型放入 `src/models/` 并在方案中引用。把校史和依据记录在 `knowledge/campus.json`。', '',
    '在项目根目录运行 `./dreamcampus verify ' + id + '` 验收，或 `./campus.sh -school ' + id + '` 启动联机。',
    '项目根目录先运行一次 `npm ci` 链接引擎。在本目录运行 `npm ci` 后，`npm run dev` 可本地开发，`npm test` 验证场景，`npm run build` 生成 `dist/index.html`。', '',
  ].join('\n'))
}

export function createSchool(root, id, name) {
  requireExternalProject(root)
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id) || ['api', 'hall'].includes(id))
    throw Error('学校 ID 必须以小写字母开头，最多 32 位，只用小写字母、数字和连字符，不能使用 api 或 hall')
  if (!name.trim() || /[\u0000-\u001f\u007f]/u.test(name)) throw Error('请输入单行校名')
  const registry = join(root, 'schools.json')
  const directory = 'schools/' + id
  const target = join(root, directory)
  const entry = { id, name:name.trim(), directory, webRoot:'dist' }
  // 独占临时名单，同时创建两个项目时不能让后写入的一方覆盖对方。
  const draft = registry + '.tmp'
  writeFileSync(draft, '', {flag:'wx'})
  try {
    const original = read(registry)
    const schools = JSON.parse(original)
    if (!Array.isArray(schools)) throw Error('schools.json 需要学校数组')
    if (schools.some(s => s.id === id || s.directory === directory)) throw Error('学校 ID 或目录已注册 ' + id)
    writeFileSync(draft, json([...schools, entry]))
    const parent = join(root,'schools')
    mkdirSync(parent, {recursive:true})
    if (realpathSync(parent) !== join(realpathSync(root),'schools')) throw Error('学校目录不能指向其他位置')
    mkdirSync(target)
    try {
      writeSchool(target, entry)
      if (read(registry) !== original) throw Error('创建期间学校名单已改变，请重试')
      renameSync(draft, registry)
    } catch (error) {
      rmSync(target, {recursive:true,force:true})
      throw error
    }
  } catch (error) {
    rmSync(draft, {force:true})
    throw error
  }
  return entry
}
