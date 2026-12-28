import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { inspectGLB, loadCampusModel, prepareCampusModels, validateModelSpec } from '../src/models.js'
import { monumentGLB } from './fixtures/monument.js'

const spec = { id: 'book', kind: 'model', name: '书脊', src: 'models/book.glb', x: -3, z: 4 }
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, a + ' 与 ' + b + ' 不一致')

// 变更夹具的清单和数据，重排 JSON/BIN，确保命中具体检查而非被总长度校验提前拦截。
function edit(change) {
  const original = Buffer.from(monumentGLB())
  const start = 20 + original.readUInt32LE(12)
  const doc = JSON.parse(original.toString('utf8', 20, start))
  let bin = original.subarray(start + 8)
  bin = change(doc, bin) ?? bin
  const json = Buffer.from(JSON.stringify(doc))
  const end = 20 + Math.ceil(json.length / 4) * 4
  const bytes = Buffer.alloc(end + 8 + Math.ceil(bin.length / 4) * 4)
  original.copy(bytes, 0, 0, 20)
  bytes.writeUInt32LE(bytes.length, 8)
  bytes.writeUInt32LE(end-20, 12)
  bytes.fill(32, 20, end)
  json.copy(bytes, 20)
  bytes.writeUInt32LE(bytes.length-end-8, end)
  bytes.writeUInt32LE(0x004e4942, end+4)
  bin.copy(bytes, end+8)
  return bytes
}

test('GLB 检查按默认场景的实例计数，组合父节点平移、子节点尺寸及旋转', async () => {
  const view = Buffer.concat([Buffer.alloc(13), monumentGLB(), Buffer.alloc(2)]).subarray(13,-2)
  const report = inspectGLB(view)
  assert.equal(report.bytes, view.byteLength)
  assert.equal(report.meshes, 3)
  assert.equal(report.primitives, 6)
  assert.equal(report.triangles, 72)
  assert.equal(report.vertices, 48)
  close(report.size.width, 2.4)
  close(report.size.depth, 1.6)
  close(report.size.height, 3.5)
  close(report.bounds.min[1], -1)
  const q = [0, Math.SQRT1_2, 0, Math.SQRT1_2]
  const rotated = inspectGLB(edit(doc => { doc.nodes[0].rotation = q }))
  close(rotated.size.width, 1.6)
  close(rotated.size.depth, 2.4)
  const matrix = new T.Matrix4().compose(new T.Vector3(3,-1,2), new T.Quaternion(...q), new T.Vector3(1,1,1))
  const m = inspectGLB(edit(doc => { delete doc.nodes[0].translation; doc.nodes[0].matrix = matrix.elements }))
  assert.deepEqual(m.bounds, rotated.bounds)
  const { object, box } = await loadCampusModel(T, GLTFLoader, view, { ...spec, y: 1.5, yaw: Math.PI/2, scale: 2 })
  const actual = new T.Box3().setFromObject(object, true)
  close(actual.min.y, 1.5)
  close(actual.getCenter(new T.Vector3()).x, spec.x)
  close(actual.getCenter(new T.Vector3()).z, spec.z)
  close(box.width, 3.2)
  close(box.depth, 4.8)
  close(box.height, 7)
})

test('同一 GLB 多次摆放独立变换，复用网格，支持显式盒和仅展示', async () => {
  const another = { ...spec, id: 'next', x: 5, yaw: Math.PI/2, scale: 2, collision: { width: 1, depth: .5, height: 3 } }
  const plan = { objects: [{ kind:'tree' }, { ...spec, collision: 'none' }, another] }
  const files = { [spec.src]: monumentGLB() }
  const models = await prepareCampusModels(T, GLTFLoader, plan, files)
  assert.equal(models.size, 2)
  const a = models.get('book'), b = models.get('next')
  assert.equal(a.box, null)
  close(a.bounds.width, 2.4)
  close(b.box.width, .5)
  close(b.box.depth, 1)
  close(b.box.height, 3)
  const first = a.object.getObjectByProperty('isMesh', true), second = b.object.getObjectByProperty('isMesh', true)
  assert.notEqual(first, second)
  assert.equal(first.geometry, second.geometry)
  assert.equal(first.material, second.material)
  assert.equal(a.object.position.x, spec.x)
  await assert.rejects(prepareCampusModels(T, GLTFLoader, plan, {}), /未提供 models\/book/)
  await assert.rejects(prepareCampusModels(T, GLTFLoader, {objects:[spec,spec]}, files), /重复模型 ID/)
})

test('GLB 只接受校内路径和内嵌资源，错误引用在调用加载器之前中止', async () => {
  for (const src of ['models/../a.glb','models//a.glb','models/%2e%2e/a.glb','https://example.org/a.glb','/a.glb','b.gltf'])
    assert.throws(() => validateModelSpec({ ...spec, src }), /相对/)
  for (const extra of [{ x: NaN }, { scale: -1 }, { yaw: null }, { collision: { width: 2 } }, { path: 'a' }])
    assert.throws(() => validateModelSpec({ ...spec, ...extra }))
  let invoked = false
  class FakeLoader { constructor() { invoked = true } }
  for (const change of [
    doc => { doc.buffers[0].uri = 'external.bin' },
    doc => { doc.images = [{uri:'https://example.org/texture.jpg'}] },
  ]) await assert.rejects(loadCampusModel(T, FakeLoader, edit(change), spec), /内嵌资源/)
  assert.equal(invoked, false)
})

test('GLB 拦截坏数据、越界索引、重复节点和坐标损坏', () => {
  assert.throws(() => inspectGLB(monumentGLB().subarray(0, 512)), /文件头/)
  for (const [change, reason] of [
    [doc => { doc.bufferViews[0].byteLength = 300 }, /bufferView/],
    [doc => { doc.accessors[0].count++ }, /accessor/],
    [doc => { doc.nodes[1].children = [0] }, /循环/],
    [doc => { doc.nodes[0].rotation = [0,0,0,0] }, /旋转/],
    [doc => { doc.meshes[0].primitives[0].mode = 1 }, /三角网格/],
    [doc => { doc.images = [{bufferView:0, mimeType:'image/png'}] }, /PNG/],
    [doc => { doc.accessors[0].max[0] = 0 }, /min、max/],
    [(_,bin) => { bin.writeFloatLE(NaN) }, /非有限值/],
    [(_,bin) => { bin[96] = 8 }, /三角形索引越界/],
  ]) assert.throws(() => inspectGLB(edit(change)), reason)
})

test('纯几何模式跳过图片解码，仍然检查贴图和网格数据', async () => {
  const data = edit((doc, bin) => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    doc.images = [{bufferView:2, mimeType:'image/png'}]
    doc.textures = [{source:0}]
    doc.materials[0].pbrMetallicRoughness.baseColorTexture = { index:0 }
    doc.bufferViews.push({buffer:0, byteOffset:bin.length, byteLength:png.length})
    doc.buffers[0].byteLength += png.length
    return Buffer.concat([bin,png])
  })
  const report = inspectGLB(data)
  assert.equal(report.textures, 1)
  assert.equal(report.images[0].mimeType, 'image/png')
  const { box } = await loadCampusModel(T, GLTFLoader, data, spec, { geometryOnly: true })
  close(box.height, 3.5)
  class BrokenLoader {
    constructor(manager) { this.manager = manager }
    async parseAsync() { this.manager.itemError('blob:broken'); return {scene:new T.Group()} }
  }
  await assert.rejects(loadCampusModel(T, BrokenLoader, data, spec), /内嵌贴图加载失败/)
})
