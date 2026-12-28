// 静态 GLB 在建校检查和浏览器载入前走同一份检查。纯数据入口不依赖 DOM 或 Three.js。
function check(ok, message) {
  if (!ok) throw new RangeError('GLB ' + message)
}
const positive = n => Number.isFinite(n) && n > 0
const natural = n => Number.isSafeInteger(n) && n >= 0
const vector = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite)
const dimensions = ['width', 'height', 'depth']
const fields = ['id', 'name', 'kind', 'x', 'z', 'src', 'y', 'yaw', 'scale', 'collision']

export function validateModelSpec(spec) {
  check(spec?.kind === 'model', '对象需要 kind 为 model')
  for (const key of Object.keys(spec)) check(fields.includes(key), '模型未知字段 ' + key)
  for (const key of ['id', 'name']) check(typeof spec[key] === 'string' && spec[key].trim(), '模型缺少 ' + key)
  const { src, x, y = 0, z, yaw = 0, scale = 1, collision = 'bounds' } = spec
  check(typeof src === 'string' && src.startsWith('models/') && src.endsWith('.glb') &&
    src.split('/').every(p => p && !p.startsWith('.') && !/[\\:%?#\x00-\x1f]/.test(p)),
    spec.id + ' 的 src 应为 src/ 下 models/ 开头的相对 .glb 路径')
  check([x,y,z,yaw].every(Number.isFinite) && Math.max(Math.abs(x), Math.abs(z)) <= 8192 &&
    Math.abs(y) <= 512 && positive(scale), spec.id + ' 的坐标、yaw 或 scale 无效')
  if (collision === 'bounds' || collision === 'none') return
  check(collision && Object.keys(collision).length === 3 && dimensions.every(k => positive(collision[k])),
    spec.id + ' 的 collision 应为 bounds、none 或宽高深均为正数的 {width,height,depth}')
}

function bytesOf(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  throw new TypeError('GLB 需要 ArrayBuffer 或二进制视图')
}

function unpack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u32 = i => view.getUint32(i, true)
  check(bytes.length >= 28 && u32(0) === 0x46546c67 && u32(4) === 2 && u32(8) === bytes.length, '文件头或长度无效，需要 GLB 2.0')
  const end = 20 + u32(12), start = end + 8
  check(start <= bytes.length && end % 4 === 0 && u32(16) === 0x4e4f534a, '缺少完整 JSON 块')
  check(u32(end+4) === 0x004e4942 && start + u32(end) === bytes.length && bytes.length % 4 === 0, '需要单一对齐的 BIN 块')
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, end)))
  check(doc?.asset?.version === '2.0', 'asset.version 须为 2.0')
  for (const key of ['buffers','bufferViews','accessors','meshes','scenes','nodes'])
    check(Array.isArray(doc[key]) && doc[key].length, '缺少 ' + key)
  for (const key of ['images','textures','materials','samplers','extensionsUsed','extensionsRequired']) {
    if (doc[key] === undefined) doc[key] = []
    check(Array.isArray(doc[key]), key + ' 须为数组')
  }
  for (const entry of [...doc.buffers, ...doc.images])
    check(entry && !Object.hasOwn(entry, 'uri'), '只允许 BIN 内嵌资源，禁止外部或 data URI')
  const length = doc.buffers[0].byteLength
  check(doc.buffers.length === 1 && natural(length) && length <= u32(end) && length >= u32(end)-3, 'buffer 长度不匹配')
  check(!doc.animations?.length && !doc.skins?.length, '请先烘焙为静态模型')
  for (const name of [...doc.extensionsUsed, ...doc.extensionsRequired])
    check(name === 'KHR_texture_transform' || /^KHR_materials_[a-z0-9_]+$/.test(name), '不支持的扩展 ' + name)
  return { doc, bin: new DataView(bytes.buffer, bytes.byteOffset + start, length) }
}

function at(list, i, label) {
  check(natural(i) && i < list.length && list[i], label + ' 引用无效 ' + i)
  return list[i]
}

function readViews(doc, bin) {
  return doc.bufferViews.map(({buffer, byteOffset = 0, byteLength, byteStride, extensions}, i) => {
    check(buffer === 0 && natural(byteOffset) && natural(byteLength) && byteLength > 0 &&
      byteOffset + byteLength <= bin.byteLength, 'bufferView ' + i + ' 越界')
    if (byteStride !== undefined) check(natural(byteStride) && byteStride % 4 === 0 && byteStride >= 4 &&
      byteStride <= 252, 'bufferView ' + i + ' 步幅无效')
    check(!extensions?.EXT_meshopt_compression, '请关闭 Meshopt 压缩')
    return new DataView(bin.buffer, bin.byteOffset + byteOffset, byteLength)
  })
}

function readAccessors(doc, views) {
  return doc.accessors.map(({ bufferView, count, componentType, byteOffset = 0, type, sparse, normalized, min, max }, i) => {
    const view = at(views, bufferView, 'accessor ' + i)
    const bytes = ({ 5120:1, 5121:1, 5122:2, 5123:2, 5125:4, 5126:4 })[componentType]
    const n = ({ SCALAR:1, VEC2:2, VEC3:3, VEC4:4 })[type]
    const stride = doc.bufferViews[bufferView].byteStride ?? n * bytes
    check(!sparse && natural(componentType) && natural(n) && natural(count) && count > 0 &&
      natural(byteOffset) && byteOffset % bytes === 0 && stride >= n*bytes &&
      byteOffset + (count-1)*stride + n*bytes <= view.byteLength, 'accessor ' + i + ' 格式不支持或越界')
    if (componentType === 5126) {
      if (min !== undefined || max !== undefined) check(vector(min, n) && vector(max, n),
        'accessor ' + i + ' 的 min、max 格式错误')
      for (let v = 0; v < count; v++) for (let c = 0; c < n; c++) {
        const value = view.getFloat32(byteOffset + v*stride + c*4, true)
        if (!Number.isFinite(value)) throw new RangeError('GLB accessor ' + i + ' 含非有限值')
        if (min && (value < Math.fround(min[c]) || value > Math.fround(max[c])))
          throw new RangeError('GLB accessor ' + i + ' 的坐标超出 min、max 边界')
      }
    }
    return { view, count, componentType, byteOffset, stride, type, normalized, min, max }
  })
}

// 校验二进制实际索引和坐标，不用可能已经过时的导出器包围盒代替几何。
function readMeshes(doc, accessors) {
  return doc.meshes.map(({primitives}, i) => {
    check(Array.isArray(primitives) && primitives.length, 'mesh ' + i + ' 无几何')
    return primitives.map(({attributes, indices, mode = 4, material, targets, extensions}) => {
      check(mode === 4 && !targets && !extensions?.KHR_draco_mesh_compression, '仅支持未压缩的静态三角网格')
      if (material !== undefined) at(doc.materials, material, 'material')
      const pos = at(accessors, attributes?.POSITION, 'POSITION')
      check(pos.componentType === 5126 && pos.type === 'VEC3' && !pos.normalized && pos.min && pos.max,
        'POSITION 需要浮点三维坐标和 min、max')
      for (const [key, idx] of Object.entries(attributes))
        check(at(accessors, idx, key).count === pos.count, key + ' 顶点数量不一致')
      let count = pos.count
      if (indices !== undefined) {
        const idx = at(accessors, indices, 'indices')
        const read = ({5121:'getUint8',5123:'getUint16',5125:'getUint32'})[idx.componentType]
        check(read && idx.type === 'SCALAR' && !idx.normalized, '三角形索引类型无效')
        count = idx.count
        for (let j = 0; j < count; j++)
          if (idx.view[read](idx.byteOffset + j*idx.stride, true) >= pos.count) throw new RangeError('GLB 三角形索引越界')
      }
      check(count % 3 === 0, '三角形顶点数量应为 3 的倍数')
      return { pos, triangles: count / 3 }
    })
  })
}

function readImages(doc, views) {
  for (const { source, sampler } of doc.textures) {
    at(doc.images, source, 'texture.source')
    if (sampler !== undefined) at(doc.samplers, sampler, 'texture.sampler')
  }
  for (const m of doc.materials) {
    const pbr = m.pbrMetallicRoughness ?? {}
    for (const info of [pbr.baseColorTexture, pbr.metallicRoughnessTexture, m.normalTexture, m.occlusionTexture, m.emissiveTexture])
      if (info !== undefined) at(doc.textures, info?.index, 'material.texture')
  }
  return doc.images.map(({mimeType, bufferView}, i) => {
    const v = at(views, bufferView, 'image ' + i)
    // Three.js 的 GLTFExporter 把末尾的四字节对齐填充也计入图片 bufferView。
    let end = v.byteLength
    while (end > 0 && end > v.byteLength - 3 && v.getUint8(end - 1) === 0) end--
    const png = mimeType === 'image/png' && end >= 45 && v.getUint32(0) === 0x89504e47 &&
      v.getUint32(4) === 0x0d0a1a0a && v.getUint32(12) === 0x49484452 && v.getUint32(16) && v.getUint32(20) &&
      v.getUint32(end - 8) === 0x49454e44
    const jpg = mimeType === 'image/jpeg' && end > 4 && v.getUint16(0) === 0xffd8 && v.getUint16(end - 2) === 0xffd9
    check(png || jpg, 'image ' + i + ' 需要完整的 PNG 或 JPEG 数据')
    return { mimeType, bytes: v.byteLength }
  })
}

// glTF 列主序。检查时不能加载 Three.js，按节点层级合并局部变换后再量取实际尺寸。
function transform(node, parent) {
  let local = node.matrix
  if (local !== undefined) {
    check(vector(local, 16) && local[3] === 0 && local[7] === 0 && local[11] === 0 && local[15] === 1 &&
      node.translation === undefined && node.rotation === undefined && node.scale === undefined, '节点 matrix 无效或与 TRS 同时使用')
  } else {
    const { translation = [0,0,0], scale = [1,1,1], rotation = [0,0,0,1] } = node
    check(vector(translation, 3) && vector(scale, 3) && vector(rotation, 4) &&
      Math.abs(Math.hypot(...rotation)-1) < .0001, '节点的平移、缩放或旋转无效')
    const [x,y,z,w] = rotation, [a,b,c] = scale
    local = [
      (1-2*(y*y+z*z))*a, 2*(x*y+w*z)*a, 2*(x*z-w*y)*a, 0,
      2*(x*y-w*z)*b, (1-2*(x*x+z*z))*b, 2*(y*z+w*x)*b, 0,
      2*(x*z+w*y)*c, 2*(y*z-w*x)*c, (1-2*(x*x+y*y))*c, 0,
      ...translation,1,
    ]
  }
  if (!parent) return local
  return local.map((_, i) => {
    const r = i % 4, k = i-r
    return parent[r]*local[k] + parent[4+r]*local[k+1] + parent[8+r]*local[k+2] + parent[12+r]*local[k+3]
  })
}

export function inspectGLB(data) {
  const bytes = bytesOf(data), { doc, bin } = unpack(bytes), views = readViews(doc, bin)
  const images = readImages(doc, views)
  const meshes = readMeshes(doc, readAccessors(doc, views))
  const scene = at(doc.scenes, doc.scene ?? 0, '默认场景')
  const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity]
  let primitives = 0, vertices = 0, triangles = 0
  for (const current of doc.scenes) {
    check(Array.isArray(current.nodes), '场景缺少节点')
    const seen = new Set(), pending = current.nodes.map(id => ({ id }))
    while (pending.length) {
      const { id, parent } = pending.pop()
      const node = at(doc.nodes, id, 'node')
      check(!seen.has(id), '场景节点循环或重复 ' + id)
      seen.add(id)
      check(!node.extensions?.EXT_mesh_gpu_instancing && node.skin === undefined, '请展开实例并烘焙为静态网格')
      const m = transform(node, parent)
      check(node.children === undefined || Array.isArray(node.children), '节点 children 无效')
      for (const child of node.children ?? []) pending.push({ id: child, parent: m })
      if (node.mesh === undefined) continue
      const parts = at(meshes, node.mesh, 'mesh')
      if (current !== scene) continue
      for (const { pos, triangles: count } of parts) {
        primitives++
        triangles += count
        vertices += pos.count
        for (let i = 0; i < pos.count; i++) {
          const off = pos.byteOffset + i*pos.stride
          const x = pos.view.getFloat32(off, true), y = pos.view.getFloat32(off+4, true), z = pos.view.getFloat32(off+8, true)
          for (let k = 0; k < 3; k++) {
            const v = m[k]*x + m[k+4]*y + m[k+8]*z + m[k+12]
            min[k] = Math.min(v, min[k])
            max[k] = Math.max(v, max[k])
          }
        }
      }
    }
  }
  const [width,height,depth] = max.map((v,i) => v - min[i])
  check(primitives && [width,height,depth].every(Number.isFinite), '默认场景没有可用网格或尺寸无效')
  return { bytes: bytes.length, meshes: meshes.length, primitives, vertices, triangles,
    textures: doc.textures.length, images, bounds: { min, max }, size: { width, height, depth } }
}

async function parseModel(T, GLTFLoader, data, { geometryOnly = false } = {}) {
  const bytes = bytesOf(data)
  inspectGLB(bytes)
  const manager = new T.LoadingManager()
  let failed = false
  manager.onError = () => { failed = true }
  manager.setURLModifier(url => {
    check(url.startsWith('blob:'), '禁止读取外部资源')
    return url
  })
  const loader = new GLTFLoader(manager)
  // 只有显式请求纯几何检查时才跳过图片解码；正式载入时不得把贴图失败当成无贴图。
  if (geometryOnly) loader.register(() => ({ name: 'DreamCampusGeometry', loadTexture: async () => null }))
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const { scene } = await loader.parseAsync(buffer, '')
  check(!failed, '内嵌贴图加载失败')
  return scene
}

function place(T, scene, spec) {
  const { x, z, y = 0, yaw = 0, scale = 1, collision = 'bounds' } = spec
  const object = new T.Group(), pivot = new T.Group()
  object.name = spec.name
  object.position.set(x,y,z)
  pivot.add(scene.clone())
  pivot.scale.setScalar(scale)
  pivot.rotation.y = yaw
  const aabb = new T.Box3().setFromObject(pivot, true)
  const { x:width, y:height, z:depth } = aabb.getSize(new T.Vector3())
  check(!aabb.isEmpty() && [width,height,depth].every(Number.isFinite), spec.id + ' 无法计算模型尺寸')
  pivot.position.set(-aabb.min.x-width/2, -aabb.min.y, -aabb.min.z-depth/2)
  object.add(pivot)
  object.traverse(part => { if (part.isMesh) part.castShadow = part.receiveShadow = true })
  object.updateMatrixWorld(true)
  const bounds = { x, y, z, width, height, depth }
  let box = null
  if (collision === 'bounds') {
    check([width,height,depth].every(positive), spec.id + ' 为平面，请明确碰撞尺寸或选择 none')
    box = { ...bounds }
  } else if (collision !== 'none') {
    const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw))
    box = { x, y, z, width: c*collision.width + s*collision.depth, height: collision.height,
      depth: s*collision.width + c*collision.depth }
  }
  return { object, bounds, box }
}

export async function loadCampusModel(T, GLTFLoader, data, spec, options) {
  validateModelSpec(spec)
  return place(T, await parseModel(T, GLTFLoader, data, options), spec)
}

// 同一份资源只解析一次。各摆放点独立变换，共用几何和材质。
export async function prepareCampusModels(T, GLTFLoader, plan, files, options) {
  const result = new Map(), scenes = new Map()
  for (const spec of plan.objects) {
    if (spec.kind !== 'model') continue
    validateModelSpec(spec)
    check(!result.has(spec.id), '重复模型 ID ' + spec.id)
    check(Object.hasOwn(files, spec.src), '未提供 ' + spec.src)
    if (!scenes.has(spec.src)) {
      try {
        scenes.set(spec.src, await parseModel(T, GLTFLoader, files[spec.src], options))
      } catch (error) {
        throw new Error(spec.src + ' 载入失败，' + error.message, { cause: error })
      }
    }
    result.set(spec.id, place(T, scenes.get(spec.src), spec))
  }
  return result
}
