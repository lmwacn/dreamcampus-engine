// 原创「书脊」纪念碑。多组节点复用同一块立方体，保留偏移过的建模原点来检验落地与居中。
export function monumentGLB() {
  const corners = [-1,-1,-1, 1,-1,-1, 1,1,-1, -1,1,-1, -1,-1,1, 1,-1,1, 1,1,1, -1,1,1]
  const faces = [0,3,2, 0,2,1, 4,5,6, 4,6,7, 0,4,7, 0,7,3, 1,2,6, 1,6,5, 0,1,5, 0,5,4, 3,7,6, 3,6,2]
  const stone = (name, material, x, y, z, w, h, d) =>
    ({ name, mesh: material, translation: [x,y,z], scale: [w/2,h/2,d/2] })
  const pieces = [
    stone('基石', 0, 0, .12, 0, 2.4, .24, 1.6),
    stone('台阶', 1, 0, .32, 0, 2.04, .16, 1.28),
    stone('左页', 1, -.32, 1.78, 0, .59, 2.76, .58),
    stone('右页', 1, .32, 1.95, 0, .59, 3.1, .58),
    stone('书脊', 2, 0, 1.77, 0, .05, 2.74, .52),
    stone('纪念牌', 2, .32, 2.04, .309, .36, 1.42, .038),
  ]
  const materials = [[.16,.19,.21,1], [.74,.69,.55,1], [.62,.31,.095,1]].map((baseColorFactor, i) =>
    ({ pbrMetallicRoughness: { baseColorFactor, metallicFactor: i === 2 ? .65 : 0, roughnessFactor: .52 } }))
  const size = corners.length * 4, bin = size + faces.length
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: '书脊', translation: [3,-1,2], children: pieces.map((_, i) => i + 1) }, ...pieces],
    meshes: materials.map((_, material) => ({ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material }] })),
    materials, buffers: [{ byteLength: bin }],
    bufferViews: [{ buffer: 0, byteLength: size }, { buffer: 0, byteOffset: size, byteLength: faces.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-1,-1,-1], max: [1,1,1] },
      { bufferView: 1, componentType: 5121, count: 36, type: 'SCALAR' },
    ],
  }))
  const jsonLength = Math.ceil(json.length / 4) * 4
  const bytes = new Uint8Array(28 + jsonLength + bin), view = new DataView(bytes.buffer)
  const uint = (offset, value) => view.setUint32(offset, value, true)
  uint(0, 0x46546c67)
  uint(4, 2)
  uint(8, bytes.length)
  uint(12, jsonLength)
  uint(16, 0x4e4f534a)
  bytes.fill(32, 20, 20 + jsonLength)
  bytes.set(json, 20)
  uint(20 + jsonLength, bin)
  uint(24 + jsonLength, 0x004e4942)
  corners.forEach((v, i) => view.setFloat32(28 + jsonLength + i * 4, v, true))
  bytes.set(faces, 28 + jsonLength + size)
  return bytes
}
