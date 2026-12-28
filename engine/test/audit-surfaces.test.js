import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'acorn'
import { auditSurfaces } from '@dreamcampus/engine/audit-surfaces'

async function fixture(t, files, output = 'dist/surface-audit.json') {
  const root = await mkdtemp(join(tmpdir(), 'campus-surfaces-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const inputs = { 'node_modules/three/index.js': {}, '../elsewhere.js': {}, 'src/texture.jpg': {} }
  for (const [file, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), source)
    inputs[file] = {}
  }
  const lines = []
  const report = await auditSurfaces({ inputs }, parse, { root, output, log: line => lines.push(line) })
  assert.equal(await readFile(join(root, output), 'utf8'), JSON.stringify(report, null, 2) + '\n')
  return { ...report, lines }
}

test('跨函数识别唐岛湾广场下的整块铺装，保留源码位置且不执行模型代码', async t => {
  const file = '唐岛湾校区/walk.js'
  const { candidates, lines, parts } = await fixture(t, {
    [file]: `import { box as slab } from '../src/walk/world.js'
      throw new Error('不应执行')
      const width = 2 * 17
      function plaza() { slab(0, -.082, -86, width, .158, 22, pavement) }
      export default function avenue() {
        const thickness = .08
        slab(0, -thickness / 2, -22, width, thickness, 199, road)
        plaza()
      }`,
  }, '独立产物/surface-audit.json')
  assert.equal(parts, 2)
  const hit = candidates.find(c => c.face === '+Y')
  assert.equal(hit.file, file)
  assert.deepEqual([hit.a.line, hit.b.line, hit.a.material, hit.b.material], [4, 7, 'pavement', 'road'])
  assert.deepEqual([hit.action, hit.areaM2, hit.gapMm], ['covered', 748, 3])
  assert.match(lines[1], /合批时复核覆盖.*748 m².*3 mm/)
})

test('区分坐标空间、遮蔽变量、活动变换和同名普通函数，保留正交墙面贴图', async t => {
  const { parts, candidates } = await fixture(t, {
    'src/room.js': `import { box, panel } from './world.js'
      const depth = 2
      const turn = Math.PI / 2
      function inside() {
        box(0, 0, 0, 2, 2, depth, wall)
        panel(1.002, 0, 0, 2, 2, paint, turn)
        if (outside) box(0, 0, 0, 2, 2, depth, different)
        box(0, 0, 0, 2, 2, depth, dynamic, getRotation())
        for (let i = 0; i < 2; i++) box(0, i, 0, 2, 2, depth, floored)
        rotate(() => box(0, 0, 0, 2, 2, depth, rotated))
      }
      function otherFloor() { box(0, 0, 0, 2, 2, depth, upstairs) }
      function movable({depth}) { box(0, 0, 0, 2, 2, depth, changing) }
      function shadow(box) { box(0, 0, 0, 2, 2, depth, unrelated) }`,
    'src/elsewhere.js': `import {box} from './world.js'
      box(0, 0, 0, 2, 2, 2, outdoors)
      add(0, 0, 0, 2, 2, 2, helper)`,
  })
  assert.equal(parts, 4)
  assert.equal(candidates.length, 1)
  const [hit] = candidates
  assert.deepEqual([hit.action, hit.face, hit.gapMm, hit.areaM2], ['review', '+X', 2, 4])
})

test('识别两种模板的参数顺序，不把传入其他网格的 add 当作箱体', async t => {
  const { parts, candidates } = await fixture(t, {
    'src/yard.js': `function buildYard() {
      const box = (m,x,y,z,w,h,d) => instance(m)
      box(base,0,-.103,0,2,.2,2)
      box(top,0,-.05,0,3,.1,3)
    }`,
    'src/campus.js': `function buildCampus() {
      function add(x,y,z,w,h,d,color,shape = cube) {}
      function solid(x,z,w,h,d,color) {}
      const skin = add(0,1,0,2,2,2,0x112233).material
      solid(0,0,2,2,2,0x445566)
      add(0,1,0,2,2,2,0x778899,sphere)
    }`,
  })
  assert.equal(parts, 4)
  assert.ok(candidates.some(c => c.a.material === 'base' && c.b.material === 'top' && c.face === '+Y'))
  assert.ok(candidates.some(c => c.a.material === '0x112233' && c.b.material === '0x445566'))
})

test('建校方案展开所有楼层，只标出两条交叉步道，按构件 ID 回查', async t => {
  const file = 'src/campus.plan.json'
  const hall = { id: 'hall', name: '求知楼', kind: 'building', x: 0, z: -8, width: 28, depth: 14, floors: 3 }
  const walk = { id: 'west', name: '步行道', kind: 'road', x: 0, z: 14, width: 14, depth: 5 }
  const audit = objects => fixture(t, { [file]: JSON.stringify({ spawn: { x: 0, z: 20 }, objects }) })
  const { parts, candidates, lines } = await audit([hall, walk, { ...walk, id: 'north', width: 5, depth: 12 }])
  assert.ok(parts > 1000)
  assert.equal(candidates.length, 2)
  const hit = candidates.find(c => c.face === '+Y')
  assert.deepEqual([hit.file, hit.action, hit.gapMm, hit.areaM2], [file, 'review', 0, 25])
  assert.deepEqual([hit.a.objectId, hit.b.objectId].sort(), ['north', 'west'])
  assert.equal(lines.length, 1)
  for (const building of [{ ...hall, width: 16, depth: 12, floors: 8 }, { ...hall, width: 46, floors: 1 }])
    assert.deepEqual((await audit([building])).candidates, [])

  // 紧邻的南楼后墙覆盖两侧门柱底座，终端直接给出构件 ID。
  const adjacent = await audit([hall, { ...hall, id: 'south', x: 5.035, z: 6.113, width: 16, floors: 1 }])
  assert.equal(adjacent.candidates.filter(c => c.action === 'covered' && c.face === '+Z' && c.gapMm === 3).length, 2)
  assert.match(adjacent.lines[1], /campus\.plan\.json 构件 hall \/ south.*3 mm/)
})

test('构建检查遇到无法解析的输入会失败', async t => {
  await assert.rejects(fixture(t, { 'src/bad.js': `import {box} from './world.js'; box(` }), {
    name: 'SyntaxError', message: /src\/bad\.js/,
  })
  await assert.rejects(fixture(t, { 'src/campus.plan.json': '{}' }), /src\/campus\.plan\.json.*spawn/)
})
