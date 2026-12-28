import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three'
import { createPaintTools, createPrimitives, prepareMerge } from '../src/primitives.js'

test('单位几何按建模器复用，实例按 YXZ 旋转，矩阵和材质各自保留', () => {
  const items = []
  const draw = createPrimitives(T, (geometry, material, matrix) => items.push({ geometry, material, matrix }))
  const mat = new T.MeshLambertMaterial()
  draw.box(2, 3, 4, 5, 6, 7, mat, .2, -.45, .6)
  draw.panel(1, 2, 3, 4, 5, 0x123456)
  draw.ball(4, 5, 6, 7, 8, 9, mat)
  draw.box(2, 1, 0, 6, 4, 2, mat)
  const [a, b, c, d] = items
  const original = new T.Object3D()
  original.position.set(2, 3, 4)
  original.scale.set(5, 6, 7)
  original.rotation.set(-.45, .2, .6, 'YXZ')
  original.updateMatrix()
  assert.deepEqual(a.matrix, original.matrix)
  assert.equal(a.geometry, draw.cube)
  assert.equal(a.material, mat)
  assert.equal(d.geometry, a.geometry)
  assert.notEqual(d.matrix, a.matrix)
  assert.notEqual(createPrimitives(T, () => {}).cube, draw.cube)
  assert.equal(b.geometry.type, 'PlaneGeometry')
  assert.equal(b.material, 0x123456)
  assert.deepEqual(b.matrix, new T.Matrix4().makeScale(4, 5, 1).setPosition(1, 2, 3))
  assert.equal(c.geometry.type, 'IcosahedronGeometry')
  assert.deepEqual(c.matrix, new T.Matrix4().makeScale(7, 8, 9).setPosition(4, 5, 6))
  const fitted = new T.ConeGeometry()
  draw.place(fitted, 1, 0, 0, 1, 1, 1, mat)
  assert.equal(items[4].geometry, fitted)
  assert.ok(!draw.units.has(fitted))
})

test('斜管、竖管和反向管均按端点放置，独立缓存各分段数的圆管', () => {
  const items = []
  const draw = createPrimitives(T, (g, m, matrix) => items.push({ g, matrix }))
  const start = new T.Vector3(1, 2, 3)
  for (const [end, segments] of [[new T.Vector3(4, 5, 6)], [new T.Vector3(1, 6, 3), 8], [new T.Vector3(1, -2, 3), 16]]) {
    draw.rod(...start, ...end, .2, 0x447799, segments)
    const { g, matrix } = items.at(-1)
    assert.equal(g.parameters.radialSegments, segments ?? 8)
    assert.ok(draw.units.has(g))
    assert.ok(new T.Vector3(0, -.5, 0).applyMatrix4(matrix).distanceTo(start) < 1e-12)
    assert.ok(new T.Vector3(0, .5, 0).applyMatrix4(matrix).distanceTo(end) < 1e-12)
    assert.ok(Math.abs(new T.Vector3().setFromMatrixColumn(matrix, 0).length() - .2) < 1e-12)
  }
  assert.equal(items[0].g, items[1].g)
  assert.notEqual(items[0].g, items[2].g)
})

test('合批先应用组件自身变换再切换房间坐标，保留现有顶点属性', () => {
  const parent = new T.Matrix4().makeRotationY(Math.PI / 2).setPosition(12, 3, 5)
  const geo = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute([0,0,0, 1,0,0, 0,1,0], 3))
  prepareMerge(T, geo, 0x2d8bbb, 2, 3, 4, 0, 0, Math.PI / 2, parent)
  const { position, color, normal, uv } = geo.attributes
  assert.deepEqual([...position.array], [16,6,3, 16,7,3, 16,6,4])
  assert.equal(normal.count, 3)
  assert.equal(uv.count, 3)
  assert.deepEqual([...color.array], Array(3).fill([...new Float32Array(new T.Color(0x2d8bbb).toArray())]).flat())
  uv.setXY(0, .25, .75)
  prepareMerge(T, geo, 0xff0000)
  assert.equal(geo.attributes.color, color)
  assert.equal(geo.attributes.uv, uv)
  assert.equal(uv.getX(0), .25)
  assert.equal(uv.getY(0), .75)
})

test('挤出轮廓合批剔除零法线空面，同步移动贴图、顶点色、材质分组和绘制范围', () => {
  const shape = new T.Shape([new T.Vector2(0, 0), new T.Vector2(0, 1), new T.Vector2(1, 1), new T.Vector2(1, 0)])
  // 零深度保留两套字面，侧壁的三角形全部退化。第二个轮廓的属性要随字面前移。
  const geo = new T.ExtrudeGeometry([shape, shape], { depth: 0, bevelEnabled: false }).clone()
  const { position, uv } = geo.attributes
  const color = new T.Uint8BufferAttribute(Array.from({ length: position.count * 3 }, (_, i) => i), 3, true)
  geo.setAttribute('color', color)
  geo.setDrawRange(12, 36)
  const kept = array => [...array.slice(0, array.length / 6), ...array.slice(array.length / 2, array.length * 2 / 3)]
  const expectedUV = kept(uv.array), expectedColor = kept(color.array)
  prepareMerge(T, geo, 0, 1, 2, 3)
  assert.deepEqual(geo.groups, [{ start: 0, count: 12, materialIndex: 0 }, { start: 12, count: 12, materialIndex: 0 }])
  assert.deepEqual(geo.drawRange, { start: 12, count: 12 })
  for (const attr of Object.values(geo.attributes)) assert.equal(attr.count, 24)
  assert.deepEqual([...geo.attributes.uv.array], expectedUV)
  assert.deepEqual([...geo.attributes.color.array], expectedColor)
  assert.equal(geo.attributes.color.normalized, true)
  for (let i = 0; i < position.count; ++i) {
    assert.equal(position.getZ(i), 3)
    assert.equal(Math.abs(geo.attributes.normal.getZ(i)), 1)
  }
})

test('挤出轮廓保留微小但有效的侧面和默认绘制范围', () => {
  const path = new T.Shape([new T.Vector2(0, 0), new T.Vector2(0, 1), new T.Vector2(1, 0)])
  const geo = new T.ExtrudeGeometry(path, { depth: 1e-7, bevelEnabled: false })
  const original = geo.attributes.position.array
  prepareMerge(T, geo, 0xffffff)
  assert.equal(geo.attributes.position.array, original)
  assert.equal(geo.attributes.position.count, 24)
  assert.deepEqual(geo.drawRange, { start: 0, count: Infinity })
})

test('原始画布完成绘制后再按设备缩图，保留贴字、接触阴影和墙面噪声的渲染参数', t => {
  const context = { willReadFrequently: true }
  const text = [], stops = []
  let image
  const ctx = {
    fillText(...args) { text.push(args) },
    createRadialGradient(...args) {
      assert.deepEqual(args, [64, 64, 3, 64, 64, 64])
      return { addColorStop: (...args) => stops.push(args) }
    },
    fillRect(...args) { assert.deepEqual(args, [0, 0, 128, 128]) },
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) } },
    putImageData(pixels) { image = pixels },
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else delete globalThis.document
  })
  globalThis.document = { createElement(name) {
    assert.equal(name, 'canvas')
    return { getContext(type, opts) {
      assert.equal(type, '2d')
      assert.equal(opts, context)
      return ctx
    } }
  } }
  const tools = createPaintTools(T, {
    context, letteringOptions: { polygonOffset: true },
    fit(canvas) { return { width: canvas.width / 2, height: canvas.height / 2 } },
  })
  const sign = tools.lettering('教学楼', '#333', 600, 300, 100, '宋体')
  assert.deepEqual(text, [['教', 50, 53, 100], ['学', 150, 53, 100], ['楼', 250, 53, 100]])
  assert.equal(ctx.font, '600 87px 宋体')
  assert.equal(sign.map.image.width, 150)
  assert.equal(sign.map.colorSpace, T.SRGBColorSpace)
  assert.equal(sign.map.anisotropy, 4)
  assert.equal(sign.side, T.DoubleSide)
  assert.equal(sign.alphaTest, .36)
  assert.ok(sign.polygonOffset)
  const contact = tools.contactShadow({ name: 'contact-shadow' })
  assert.deepEqual(stops, [[0, '#130f09'], [.48, '#130f0990'], [1, '#130f0900']])
  assert.equal(contact.name, 'contact-shadow')
  assert.equal(contact.opacity, .35)
  assert.ok(contact.transparent && !contact.depthWrite)
  let count = 0
  const stucco = tools.stuccoMap(() => (++count % 2) / 2)
  assert.equal(count, 512 * 512)
  assert.deepEqual([...image.data.slice(0, 8)], [127, 127, 127, 255, 9, 9, 9, 255])
  assert.equal(stucco.colorSpace, T.NoColorSpace)
  assert.equal(stucco.wrapS, T.RepeatWrapping)
  assert.equal(stucco.wrapT, T.RepeatWrapping)
})
