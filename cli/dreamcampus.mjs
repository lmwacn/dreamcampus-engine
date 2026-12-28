#!/usr/bin/env node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { spawn } from 'node:child_process'
import { initWorkspace, linkEngine, requireExternalProject } from './init.mjs'
import { createSchool } from './create-school.mjs'
import { assetCatalog } from '../engine/src/construction.js'
import { inspectGLB } from '../engine/src/models.js'
import { projects, engineStatus, inspectProject, loadIndex, knowledge, selectRows, selectViews } from '../engine/toolkit/project.mjs'

const home = resolve(fileURLToPath(new URL('../', import.meta.url)))
const root = process.env.DREAMCAMPUS_PROJECT ? resolve(process.env.DREAMCAMPUS_PROJECT) : null
const engine = join(home, 'engine')
const usage = `造梦校园引擎 · DreamCampus Engine
./dreamcampus info                                     定位引擎、项目、Skill 与文档
./dreamcampus init 新目录                              初始化独立项目目录
./dreamcampus schools                                  查看正式名单
./dreamcampus create ID 校名                           在独立项目中新建空白校园
./dreamcampus inspect ID [--kind building --search 名称 --id 标识]
./dreamcampus views ID [--site 校区 --search 名称 --limit 30 --offset 0]
./dreamcampus nearby ID --x 数值 --z 数值 [--radius 20 --site 校区]
./dreamcampus knowledge ID                             查看校史依据与创作约束
./dreamcampus assets [关键词]                          查询通用构件
./dreamcampus model 路径.glb                           检查独立模型
./dreamcampus build ID | dev ID | serve [ID]           构建、预览或联机
./dreamcampus check [ID]                               核对引擎包、空间、资料与模型
./dreamcampus verify [ID] [--online]                   构建、检查、巡检和可选联机测试
./dreamcampus screenshot ID [--view 机位]              使用已构建的独立页
./dreamcampus compare ID --view 机位 --reference 照片   左右对照
./dreamcampus tour ID [--view 机位 --view 机位]        多机位串行巡检
./dreamcampus upgrade                                  同步项目根目录的引擎链接与版本
截图选项  --site 校区 --time HH:MM --season 季节 --condition 天气 --walk
          --quality performance|natural|high
          --width 960 --height 540 --output 新目录 --timeout 毫秒
校区、机位、对象标识从 inspect 和 views 获得。省略可选 ID 时处理学校名单中的全部项目。
用 ./dreamcampus info 查找文档。Windows 使用 node ${root ? "scripts" : "cli"}/dreamcampus.mjs 代替 ./dreamcampus。`

const json = value => JSON.stringify(value, null, 2) + '\n'
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
function run(command, args, cwd) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, stdio: ['inherit', 2, 2], shell: command === 'npm.cmd' })
    child.once('error', error => fail(error.code === 'ENOENT' ?
      Error('无法运行 ' + command + '，请检查命令和工作目录 ' + cwd, {cause:error}) : error))
    child.once('exit', (code, signal) => code === 0 ? done() :
      fail(Error([command, ...args].join(' ') + ' 失败 ' + (signal || code))))
  })
}
async function install(directory) {
  if (!existsSync(join(directory, 'node_modules/.package-lock.json')))
    await run(npm, ['ci', '--no-audit', '--no-fund', '--prefer-offline'], directory)
}
async function build(project, testing) {
  const {directory} = project
  engineStatus(home, root, directory)
  await install(directory)
  const checkScene = testing && existsSync(join(directory, 'tests/campus.test.mjs'))
  await run(npm, checkScene ? ['test'] : ['run','build'], directory)
  const file = join(directory, 'dist/index.html')
  if (!existsSync(file)) throw Error('构建未产出 ' + file)
  return file
}
function options(args, names) {
  const specs = {}
  for (const key of names) {
    const type = ['online','walk'].includes(key) ? 'boolean' : 'string'
    specs[key] = { type, multiple: key === 'view' }
  }
  // parseArgs 默认会把负坐标当作选项。
  const argv = []
  for (let i = 0; i < args.length; i++) {
    if (['--x','--z'].includes(args[i]) && /^-[.0-9]/.test(args[i+1])) argv.push(args[i] + '=' + args[++i])
    else argv.push(args[i])
  }
  const {values, positionals} = parseArgs({args: argv, options: specs, allowPositionals: true})
  for (const key in values) {
    const value = values[key]
    if (value === '' || Array.isArray(value) && value.some(v => !v.trim())) throw Error('--' + key + ' 缺少值')
    if (['x','z','radius','offset','limit','width','height','timeout'].includes(key)) {
      if (!value.trim() || !Number.isFinite(Number(value))) throw Error('--' + key + ' 需要有限数值')
      values[key] = Number(value)
    }
  }
  return { values, positionals }
}
function outputDirectory(id, path) {
  if (path) return resolve(path)
  const base = join(root, 'reports', id)
  mkdirSync(base, { recursive: true })
  return mkdtempSync(join(base, new Date().toISOString().replaceAll(':','-') + '-'))
}
async function visuals(command, project, index, values) {
  const {view,site,output,online,...options} = values
  const views = selectViews(index, view, site, command === 'tour' || command === 'verify')
  if (['screenshot','compare'].includes(command) && views.length !== 1) throw Error('多机位请用 tour')
  if (command === 'compare' && (!options.reference || !view)) throw Error('compare 需要 --view 和 --reference')
  await install(engine)
  const {captureViews} = await import('../engine/toolkit/visual.mjs')
  const out = outputDirectory(project.id, output)
  const report = join(out, 'report.json')
  if (existsSync(report)) throw Error('报告已存在，请使用新目录 ' + report)
  const result = await captureViews({directory:project.directory, views, output:out, ...options})
  const capture = { school: project.id, report, ...result }
  writeFileSync(report, json(capture), {flag:'wx'})
  return capture
}

async function verify(project, values) {
  const file = await build(project, true)
  const {report,index} = await inspectProject(home, root, project)
  const surface = join(project.directory, 'dist/surface-audit.json')
  if (existsSync(surface)) {
    const {parts,candidates} = JSON.parse(readFileSync(surface,'utf8'))
    report.surfaces = { file: surface, parts, review: candidates.length }
  }
  const capture = await visuals('verify', project, index, values)
  if (values.online) await run(process.execPath, [join(engine,'scripts/check-online.mjs'),project.id], root)
  return { ...report, file, capture, online: values.online ? 'passed' : 'not-run', ok: capture.ok }
}

const query = ['site','search','id','limit','offset']
const picture = ['view','site','time','season','condition','quality','walk','output','width','height','timeout']
const actions = new Map([
  ['schools',[]], ['info',[]], ['init',[]], ['create',[]], ['model',[]], ['assets',[]], ['knowledge',[]],
  ['inspect',[...query,'kind']], ['views',query], ['nearby',[...query,'kind','x','z','radius']],
  ['check',[]], ['verify',[...picture,'online']], ['screenshot',picture], ['tour',picture],
  ['compare',[...picture,'reference']], ['build',[]], ['dev',[]], ['serve',[]], ['upgrade',[]],
])
async function main([command,...args]) {
  if (!command || ['help','--help','-h'].includes(command)) return usage
  if (!actions.has(command)) throw Error('未知命令 ' + command + '，用 --help 查看用法')
  const {values,positionals} = options(args, actions.get(command))
  const [id, name] = positionals
  if (command === 'info') {
    if (positionals.length) throw Error('info 不需要参数')
    return { home, project:root, version:JSON.parse(readFileSync(join(engine,'package.json'),'utf8')).version,
      skill:join(home,'.agents/skills/dreamcampus/SKILL.md'), guide:join(home,'docs/智能体开发.md') }
  }
  if (command === 'init') {
    if (!id?.trim() || positionals.length !== 1) throw Error('init 需要一个尚不存在的目录')
    return initWorkspace(id)
  }
  if (!['assets','model'].includes(command)) {
    if (!root) throw Error('请从独立项目运行该命令。可先用 ./dreamcampus init ../校园项目 创建空项目')
    requireExternalProject(root)
  }
  if (command === 'upgrade') {
    if (positionals.length) throw Error('引擎由项目统一管理，upgrade 不接受学校 ID')
    return linkEngine(root, true)
  }
  if (['create','build','dev','verify','serve','inspect','views','nearby','tour','screenshot','compare'].includes(command)) linkEngine(root)
  if (command === 'create') {
    if (!name || positionals.length !== 2) throw Error('create 需要学校 ID 与校名')
    return createSchool(root, id, name)
  }
  if (positionals.length > 1) throw Error('多余的参数 ' + name)
  if (command === 'assets') return assetCatalog.filter(a => !id || [a.name,a.id,a.description].some(v => v.includes(id)))
  if (command === 'model') {
    if (!id) throw Error('model 需要 GLB 文件路径')
    return inspectGLB(readFileSync(id))
  }
  const all = projects(root)
  if (command === 'schools' && !id) return all
  if (command === 'schools') throw Error('schools 不需要参数')
  const chosen = id ? all.filter(s => s.id === id) : all
  if (!chosen.length) throw Error('未找到已注册学校 ' + (id || ''))
  if (!id && !['verify','check','serve'].includes(command)) throw Error('请指定学校 ID')
  const [project] = chosen
  const dir = project.directory
  if (command === 'serve') {
    for (const p of chosen) engineStatus(home, root, p.directory)
    if (process.platform === 'win32') await run('go',['run','.','-build','-root',root,
      '-db',join(root, 'campus-server', 'data/campus.db'),
      ...(id ? ['-school',id] : [])],join(home,'server'))
    else await run(join(root,'campus.sh'), id ? ['-school',id] : [], root)
    return
  }
  if (command === 'dev') {
    engineStatus(home, root, dir)
    await install(dir)
    return run(npm,['run','dev'],dir)
  }
  if (command === 'build') return { file:await build(project,false) }
  if (command === 'knowledge') return knowledge(dir)
  if (['check','verify'].includes(command)) {
    if (!id && chosen.length > 1 && (values.output || values.view || values.site)) throw Error('指定目录、机位或校区时请同时指定学校')
    const results = []
    for (const p of chosen) {
      try {
        results.push(command === 'verify' ? await verify(p,values) : { ok:true, ...(await inspectProject(home,root,p)).report })
      } catch (error) {
        results.push({ id:p.id, ok:false, error:error.message })
      }
    }
    return { ok: results.every(r=>r.ok), results }
  }
  if (command === 'nearby') {
    if (values.x === undefined || values.z === undefined) throw Error('nearby 需要 --x 和 --z，负数写作 --x=-10')
    values.radius ??= 20
  }
  engineStatus(home, root, dir)
  const index = await loadIndex(dir)
  if (['inspect','nearby','views'].includes(command)) return selectRows(index,{ ...values, views:command === 'views' })
  return visuals(command, project, index, values)
}

try {
  const result = await main(process.argv.slice(2))
  if (result !== undefined) process.stdout.write(typeof result === 'string' ? result + '\n' : json(result))
  if (result?.ok === false) process.exitCode = 1
} catch (error) {
  console.error(json({ok: false, error: error.message, cause: error.cause?.message}).trim())
  process.exitCode = 1
}
