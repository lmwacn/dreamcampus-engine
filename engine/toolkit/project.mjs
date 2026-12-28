import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { validateSchoolEnvironment } from '../src/outdoors.js'
import { inspectPassages } from './walk.mjs'
import { readModelFiles } from '../src/planAssets.js'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const text = value => typeof value === 'string' && value.trim().length > 0
const has = (directory, path) => existsSync(join(directory, path))

function localFile(parent, name) {
  if (!text(name) || isAbsolute(name) || /[:\\\0]/.test(name) || name.split('/').some(s => !s || s.startsWith('.')))
    throw Error('请输入工程内的相对路径 ' + name)
  let path
  try {
    path = realpathSync(resolve(parent, name))
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('找不到工程文件 ' + name, {cause:error})
    throw error
  }
  const rel = relative(realpathSync(parent), path)
  if (rel.startsWith('..') || isAbsolute(rel)) throw Error('路径超出工程 ' + name)
  return path
}

export function projects(root) {
  const entries = json(join(root, 'schools.json'))
  if (!Array.isArray(entries)) throw Error('schools.json 应为学校数组')
  const ids = new Set()
  return entries.map(({ id, name, directory }) => {
    if (!text(id) || !/^[a-z][a-z0-9-]{0,31}$/.test(id) || ['api', 'hall'].includes(id) || ids.has(id) || !text(name))
      throw Error('学校标识重复或无效 ' + id)
    ids.add(id)
    return { id, name, directory: localFile(root, directory) }
  })
}

// 从每所学校的实际模块搜索路径验证同一份源码，防止遗留安装包遮住项目根目录的链接。
export function engineStatus(home, root, directory = root) {
  const source = realpathSync(join(home, 'engine'))
  const { name, version } = json(join(source, 'package.json'))
  const spec = json(join(root, 'package.json')).dependencies?.[name]
  const lock = json(join(root, 'package-lock.json')).packages
  const key = 'node_modules/' + name
  if (!spec?.startsWith('file:') || lock['']?.dependencies?.[name] !== spec ||
      !lock[key]?.link || lock[key].resolved !== spec.slice(5))
    throw Error('项目根目录的引擎声明与锁文件不一致，请执行 ./dreamcampus upgrade')
  const local = spec.slice(5)
  if (lock[local]?.name !== name || lock[local]?.version !== version)
    throw Error('项目锁定的引擎版本 ' + lock[local]?.version + ' 与源码 ' + version + ' 不一致，请核对后执行 ./dreamcampus upgrade')
  if (realpathSync(resolve(root, local)) !== source || !existsSync(join(root,key)) ||
      realpathSync(join(root,key)) !== source)
    throw Error('根目录尚未链接到当前引擎，请在项目根目录运行 npm ci')
  if (directory !== root) {
    const school = json(join(directory, 'package.json'))
    if (school.dependencies?.[name] || school.devDependencies?.[name] || existsSync(join(directory,key)))
      throw Error('学校存在独立引擎依赖，请移除校内声明并在本校执行 npm ci，使用项目根目录的公共链接 ' + directory)
  }
  const loaded = createRequire(join(directory,'package.json')).resolve(name + '/school.schema.json')
  if (realpathSync(loaded) !== join(source,'school.schema.json'))
    throw Error('学校加载了其他引擎 ' + loaded)
  return { version, source }
}

function uniqueRows(rows, label) {
  if (!Array.isArray(rows)) throw Error(label + ' 必须是数组')
  const ids = new Set()
  for (const row of rows) {
    if (!text(row?.id) || ids.has(row.id)) throw Error(label + ' 的 id 缺失或重复 ' + row?.id)
    ids.add(row.id)
  }
  return ids
}

export function checkIndex({objects, views}) {
  uniqueRows(objects, 'objects')
  const byId = new Map(objects.map(o => [o.id, o]))
  const hashes = new Set()
  uniqueRows(views, 'views')
  if (!views.length) throw Error('没有可验收机位')
  for (const v of objects) {
    if (![v.kind, v.name, v.site, v.source].every(text) || ![v.x, v.z].every(Number.isFinite) ||
        [v.width, v.depth].some(n => n !== undefined && !(Number.isFinite(n) && n > 0)))
      throw Error('空间对象缺少名称、来源、校区或有效尺寸坐标 ' + v.id)
  }
  for (const object of objects) {
    if (object.buildingId === undefined) continue
    const building = byId.get(object.buildingId)
    if (building?.kind !== 'building' || building.site !== object.site)
      throw Error('空间对象未关联同校区的建筑 ' + object.id)
  }
  for (const view of views) {
    if (![view.name, view.site].every(text) || typeof view.hash !== 'string' || view.hash.startsWith('#') ||
        (view.objectId !== undefined && byId.get(view.objectId)?.site !== view.site))
      throw Error('机位无效或关联对象不在本校区 ' + view.id)
    if (hashes.has(view.hash)) throw Error('机位链接重复 ' + view.hash)
    hashes.add(view.hash)
  }
}

export function knowledge(directory, index) {
  const notes = json(localFile(directory, 'knowledge/campus.json'))
  uniqueRows(notes, '校史与创作记录')
  const objects = index && new Set(index.objects.map(v => v.id))
  for (const note of notes) {
    if (!['confirmed', 'inferred', 'designed', 'constraint'].includes(note.type) || !text(note.text))
      throw Error('记录类别或内容无效 ' + note.id)
    if (note.type !== 'designed' && !text(note.source)) throw Error('记录需注明依据 ' + note.id)
    if (note.source && !/^https?:\/\//.test(note.source) && !statSync(localFile(directory, note.source)).isFile())
      throw Error('资料路径须指向文件 ' + note.id)
    if (note.objectId !== undefined && objects && !objects.has(note.objectId)) throw Error('记录引用了不存在的场景对象 ' + note.id)
  }
  return notes
}

export async function loadIndex(directory) {
  let index
  if (has(directory, 'dreamcampus.mjs')) {
    const adapter = await import(pathToFileURL(localFile(directory, 'dreamcampus.mjs')))
    index = await adapter.default()
  } else if (has(directory, 'src/campus.plan.json')) {
    const { inspectCampusPlan } = await import('../src/construction.js')
    index = inspectCampusPlan(json(join(directory, 'src/campus.plan.json')))
  } else {
    throw Error('工程缺少空间索引，请提供 dreamcampus.mjs 或 src/campus.plan.json')
  }
  checkIndex(index)
  for (const source of new Set(index.objects.map(object => object.source))) {
    if (!statSync(localFile(directory, source)).isFile()) throw Error('空间对象来源须为工程文件 ' + source)
  }
  return index
}

export function selectRows(index, {kind, site, search, id, offset = 0, limit = 30, views, x, z, radius}) {
  let items = views ? index.views : index.objects
  const sites = new Set(items.map(o => o.site))
  if (site && !sites.has(site)) throw Error('找不到校区 ' + site + '，可选 ' + [...sites].join('、'))
  if (site) items = items.filter(o => o.site === site)
  if (kind) items = items.filter(o => o.kind === kind)
  if (id) items = items.filter(o => o.id === id)
  if (search) items = items.filter(o => (o.name + ' ' + o.id).toLowerCase().includes(search.toLowerCase()))
  if (x !== undefined || z !== undefined || radius !== undefined) {
    if (![x,z,radius].every(Number.isFinite) || radius < 0) throw Error('附近查询需要数值 x、z 和非负半径')
    if (!site && sites.size > 1) throw Error('附近查询须指定校区 --site ' + [...sites].join(' / '))
    items = items.map(o => ({ ...o, distance: Math.hypot(o.x - x, o.z - z) }))
      .filter(o => o.distance <= radius).sort((a,b) => a.distance - b.distance)
  }
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw Error('offset 须为非负整数，limit 须为正整数')
  if (id && !items.length) throw Error('找不到标识 ' + id)
  return { total: items.length, offset, items: items.slice(offset, offset + limit) }
}

export function selectViews(index, requests, site, tour) {
  const views = index.views.filter(v => !site || v.site === site)
  if (!views.length) throw Error('该校区没有机位 ' + site)
  if (requests?.length) return requests.map(label => {
    const direct = views.find(v => v.id === label)
    if (direct) return direct
    const matches = views.filter(v => v.name === label || v.hash === label)
    if (matches.length !== 1) throw Error('机位不存在或有重名，请用 views 查询唯一 id ' + label)
    return matches[0]
  })
  if (!tour) return [views[0]]
  // 自动巡检优先覆盖不同校区，再各加一个室内机位。避免把数千个房间全部加载。
  const route = []
  for (const key of new Set(views.map(v => v.site))) {
    const local = views.filter(v => v.site === key)
    const indoor = v => v.floor !== undefined || /inside\/|^room\//.test(v.hash)
    const exterior = local.find(v => !indoor(v)) ?? local[0]
    const other = local.find(v => v !== exterior && indoor(v)) ?? local.find(v => v !== exterior)
    route.push(exterior)
    if (other) route.push(other)
  }
  return route
}

export async function inspectProject(home, root, project) {
  const { id, directory } = project
  const engine = engineStatus(home, root, directory)
  const environment = json(join(directory, 'src/school.json'))
  validateSchoolEnvironment(environment)
  const index = await loadIndex(directory)
  const notes = knowledge(directory, index)
  const models = []
  let passages
  if (has(directory, 'src/campus.plan.json')) {
    const plan = json(join(directory, 'src/campus.plan.json'))
    const { buildCampus } = await import(pathToFileURL(localFile(directory, 'src/campus.js')))
    passages = inspectPassages(await buildCampus(), index)
    readModelFiles(join(directory, 'src'), plan, (src, stats) => models.push({ src, ...stats }))
  }
  const sites = [...new Set(index.objects.concat(index.views).map(o => o.site))]
  const report = { id, engine, environment, sites, objects: index.objects.length, views: index.views.length, notes: notes.length, models, passages }
  return { report, index }
}
