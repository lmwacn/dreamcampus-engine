import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { drawGround, drawStructure } from '../src/construction/geometry.js'
import { inspectCampusPlan } from '../src/construction/plan.js'
import { inspectSurfaces } from '../src/surfaces.js'

// 只读取字面量和常量算式。不加载学校模块，也不求值函数调用或对象属性。
function numeric(node, scope) {
  if (!node) return NaN
  if (node.type === 'Literal' && typeof node.value === 'number') return node.value
  if (node.type === 'Identifier' && typeof scope.get(node.name) === 'number') return scope.get(node.name)
  if (node.type === 'MemberExpression' && !node.computed && !scope.has('Math') &&
      node.object.name === 'Math' && node.property.name === 'PI') return Math.PI
  if (node.type === 'UnaryExpression') {
    if (node.operator === '-') return -numeric(node.argument, scope)
    if (node.operator === '+') return numeric(node.argument, scope)
  }
  if (node.type === 'BinaryExpression') {
    const a = numeric(node.left, scope), b = numeric(node.right, scope)
    if (node.operator === '+') return a + b
    if (node.operator === '-') return a - b
    if (node.operator === '*') return a * b
    if (node.operator === '/') return a / b
  }
  return NaN
}

function dimensions(kind, args, scope, source) {
  // add 的第八个参数可以把立方体换成任意网格。部分 box 调用把材质放在首位。
  if (args.some(node => node.type === 'SpreadElement') || (kind === 'add' && args.length !== 7)) return
  const panel = kind === 'panel'
  const material = args[kind === 'yard' ? 0 : panel || kind === 'solid' ? 5 : 6]
  if (!material) return
  const values = (kind === 'yard' ? args.slice(1) : args).map(node => numeric(node, scope))
  if (kind === 'solid') values.splice(1, 0, values[3] / 2)
  if (panel) values.splice(5, 0, 0)
  const [x, y, z, w, h, d, , ry = 0, rx = 0, rz = 0] = values
  if (![x, y, z, w, h, d, ry, rx, rz].every(Number.isFinite) || w <= 0 || h <= 0 || (!panel && d <= 0)) return
  const label = material.type === 'CallExpression' ? material.callee : material
  return { x, y, z, w, h, d, ry, rx, rz, material: source.slice(label.start, label.end).replace(/\s+/g, ' ').slice(0, 64) }
}

function shadow(pattern, scope) {
  if (pattern?.type === 'Identifier') scope.set(pattern.name, undefined)
  if (pattern?.type === 'AssignmentPattern') shadow(pattern.left, scope)
  if (pattern?.type === 'RestElement') shadow(pattern.argument, scope)
  if (pattern?.type === 'ArrayPattern') pattern.elements.forEach(p => shadow(p, scope))
  if (pattern?.type === 'ObjectPattern') pattern.properties.forEach(p => shadow(p.value ?? p, scope))
}

function scan(source, parse) {
  const program = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true })
  const groups = []
  const group = () => {
    const g = { parts: [], calls: new Set() }
    groups.push(g)
    return g
  }
  function body(nodes, scope, current) {
    const statements = nodes.map(n => n.type.startsWith('Export') ? n.declaration : n).filter(Boolean)
    const functions = []
    function declare(name, fn) {
      const params = fn.params.map(p => (p.type === 'AssignmentPattern' ? p.left : p).name).join(',')
      if (name === 'box' && params === 'm,x,y,z,w,h,d') scope.set(name, 'yard')
      else if (name === 'add' && params === 'x,y,z,w,h,d,color,shape') scope.set(name, 'add')
      else if (name === 'solid' && params === 'x,z,w,h,d,color') scope.set(name, 'solid')
      else if (fn.body.type === 'BlockStatement') {
        const child = group()
        if (name) scope.set(name, child)
        functions.push({ fn, child })
      }
    }
    // 别名和同名局部变量以词法作用域为准。条件分支、循环、回调内的变换在场景合批时检查。
    for (const n of statements) {
      if (n.type === 'ImportDeclaration') {
        for (const spec of n.specifiers) {
          const name = spec.imported?.name
          const known = /\/world\.js$/.test(n.source.value) && (name === 'box' || name === 'panel')
          scope.set(spec.local.name, known ? name : undefined)
        }
      }
      if (n.type === 'FunctionDeclaration') declare(n.id?.name, n)
      if (n.type === 'VariableDeclaration') for (const { id, init } of n.declarations) {
        shadow(id, scope)
        if (n.kind === 'const' && id.name && ['ArrowFunctionExpression', 'FunctionExpression'].includes(init?.type))
          declare(id.name, init)
      }
    }
    function expression(n) {
      if (!n) return
      if (n.type === 'MemberExpression') expression(n.object)
      if (n.type === 'AwaitExpression') expression(n.argument)
      if (n.type !== 'CallExpression' || n.optional) return
      const target = scope.get(n.callee.name)
      if (typeof target === 'string') {
        const part = dimensions(target, n.arguments, scope, source)
        if (part) current.parts.push({ line: n.loc.start.line, column: n.loc.start.column + 1, ...part })
      } else if (target?.calls) current.calls.add(target)
      n.arguments.forEach(expression)
    }
    for (const n of statements) {
      if (n.type === 'VariableDeclaration') for (const { id, init } of n.declarations) {
        if (n.kind === 'const' && id.name) {
          const value = numeric(init, scope)
          if (Number.isFinite(value)) scope.set(id.name, value)
        }
        expression(init)
      }
      if (n.type === 'ExpressionStatement') expression(n.expression)
      if (n.type === 'ReturnStatement') expression(n.argument)
    }
    for (const { fn, child } of functions) {
      const local = new Map(scope)
      fn.params.forEach(p => shadow(p, local))
      body(fn.body.body, local, child)
    }
  }
  body(program.body, new Map(), group())
  return groups
}

function reportPair({ a, b, face, center, gap, area, action }) {
  return { a, b, face, center, action, gapMm: Number((gap * 1000).toFixed(4)), areaM2: Number(area.toFixed(6)) }
}

// 方案中的坐标已知。只收集内置的不透明箱体，不加载学校代码、外部网格或贴图。
function inspectPlan(source) {
  const { bounds, objects } = inspectCampusPlan(JSON.parse(source))
  const parts = []
  let objectId = '$ground'
  function box(x, y, z, w, h, d, tint, ry = 0, rx = 0, rz = 0) {
    if (tint === kit.glass) return
    const material = typeof tint === 'number' ? '0x' + tint.toString(16).padStart(6, '0') : tint
    parts.push({ objectId, material, x, y, z, w, h, d, ry, rx, rz })
  }
  const kit = {
    box, solid: box, material: color => color, wall: 'wall', glass: 'glass', lawn: 'lawn', paving: 'paving', light: 'light',
    block() {}, shade() {}, label() {}, rod() {},
  }
  drawGround(kit, bounds)
  for (const item of objects) {
    objectId = item.id
    drawStructure(kit, item)
  }
  return { parts: parts.length, pairs: inspectSurfaces(parts).map(reportPair) }
}

// 不把不同文件、互不调用的楼层、房间局部坐标硬拼到一个场景中。
function inspectFile(source, parse) {
  const groups = scan(source, parse)
  const pairs = new Map()
  for (const start of groups) {
    const reachable = new Set([start])
    const parts = []
    for (const g of reachable) {
      parts.push(...g.parts)
      for (const called of g.calls) reachable.add(called)
    }
    if (parts.length < 2) continue
    for (const pair of inspectSurfaces(parts)) {
      const { a, b, face } = pair
      const key = [[a.line, a.column], [b.line, b.column]].sort().join('/') + face
      pairs.set(key, reportPair(pair))
    }
  }
  return { parts: groups.reduce((sum, g) => sum + g.parts.length, 0), pairs: [...pairs.values()] }
}

export async function auditSurfaces(metafile, parse, {
  root = process.cwd(), output = 'dist/surface-audit.json', log = console.log,
} = {}) {
  const report = { parts: 0, candidates: [] }
  for (const name of Object.keys(metafile.inputs).sort()) {
    const file = relative(root, resolve(root, name)).replaceAll('\\', '/')
    const plan = file === 'src/campus.plan.json'
    if (!plan && (!/\.m?js$/.test(file) || isAbsolute(file) || file.startsWith('../') || file.split('/').includes('node_modules'))) continue
    const source = await readFile(resolve(root, file), 'utf8')
    if (!plan && !/\/world\.js|\b(?:box|add)\s*\(/.test(source)) continue
    try {
      const { parts, pairs } = plan ? inspectPlan(source) : inspectFile(source, parse)
      report.parts += parts
      for (const pair of pairs) report.candidates.push({ file, ...pair })
    } catch (error) {
      error.message = `表面检查失败 · ${file} · ${error.message}`
      throw error
    }
  }
  report.candidates.sort((a, b) => b.areaM2 - a.areaM2)
  const target = resolve(root, output)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, JSON.stringify(report, null, 2) + '\n')
  log(`表面检查 · ${report.parts} 个静态构件，${report.candidates.length} 对候选面，报告 ${output}`)
  // 同一材质表达式和地坪以下的底面留在完整报告；终端只列最值得查看的三处。
  const highlights = report.candidates.filter(({ a, b, face, center }) =>
    a.material !== b.material && !(face === '-Y' && center[1] <= .005))
  for (const { file, a, b, face, gapMm, areaM2, action } of highlights.slice(0, 3)) {
    const hint = action === 'covered' ? '合批时复核覆盖' : '核对层次'
    const where = a.objectId ? `构件 ${a.objectId} / ${b.objectId}` : `第 ${a.line} / ${b.line} 行`
    log(`  ${hint} · ${file} ${where} · ${a.material} / ${b.material} · ${face} · ${areaM2} m² · ${gapMm} mm`)
  }
  return report
}
