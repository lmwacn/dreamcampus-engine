// 在课桌标高积分窗外漫射光和灯管照度。每间教室占 5.25 KiB，楼层和同向平移副本共用。
const width = 48, depth = 28, worktop = .79

// 窗洞 [x1,z1,x2,z2,窗台高,窗顶高]，灯管 [x1,z1,x2,z2,安装高]，高度均相对本层地面。
function localSources(lines, room, window) {
  if (!Array.isArray(lines)) throw new TypeError('请提供窗洞与灯管线段数组')
  return lines.map(line => {
    if (!Array.isArray(line) || line.length !== (window ? 6 : 5) || !line.every(Number.isFinite))
      throw new TypeError('采光线段需要平面端点和高度')
    const [x, z, u, v, a, b] = line
    if ((x === u && z === v) || a < 0 || (window ? b <= a : a <= worktop))
      throw new RangeError('窗洞或灯管的尺寸、标高无效')
    return [x-room.minX, z-room.minZ, u-room.minX, v-room.minZ, a, ...(window ? [b] : [])]
  })
}

function samples(lines) {
  const points = []
  for (const [x, z, u, v, bottom, top] of lines) {
    const length = Math.hypot(u - x, v - z)
    const n = Math.min(12, Math.ceil(length / .8))
    const height = (top === undefined ? bottom : (bottom + top) / 2) - worktop
    const weight = length / n * (top === undefined ? 1 / 1.78 : top - bottom)
    for (let i = 0; i < n; i++) {
      const t = (i + .5) / n
      points.push({ x: x + (u-x)*t, z: z + (v-z)*t, height, weight,
        nx: (z-v) / length, nz: (u-x) / length })
    }
  }
  return points
}

function bake(pixels, stride, tile) {
  const { w, d, left, top } = tile
  const sky = samples(tile.windows), tubes = samples(tile.lamps)
  // 二次漫反射近似为与单位面积开窗量、灯管长度成正比的柔光。无光源的房间不自行发亮。
  const density = sources => sources.reduce((sum, point) => sum + point.weight, 0) / (w*d)
  const bounce = Math.min(.18, .65*density(sky)), fill = Math.min(.2, 4.7*density(tubes))
  for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
    const x = i*w/(width-1), z = j*d/(depth-1)
    let day = 0, lamp = 0, dx = 0, dz = 0
    for (const p of sky) {
      const a = p.x-x, b = p.z-z, inv = 1 / Math.sqrt(a*a + b*b + p.height*p.height + .36)
      // 洞口投影面积 × 工作面的入射角。沿墙看去的窗缝对黑板中央贡献很少。
      const amount = p.weight * Math.abs(a*p.nx + b*p.nz) * inv*inv*inv * (.42 + .58*Math.max(0, p.height)*inv)
      day += amount
      dx += amount*a*inv
      dz += amount*b*inv
    }
    for (const p of tubes) {
      const a = p.x-x, b = p.z-z
      const ray = p.height / (a*a + b*b + p.height*p.height)
      lamp += p.weight*ray*ray
    }
    const k = 4*((top+j)*stride + left+i)
    pixels[k] = Math.round(255*(1-Math.exp(-bounce-.91*day)))
    pixels[k+1] = Math.round(255*(1-Math.exp(-fill-6.1*lamp)))
    pixels[k+2] = Math.round(127.5*(1 + dx/Math.max(day, .001)))
    pixels[k+3] = Math.round(127.5*(1 + dz/Math.max(day, .001)))
  }
}

const vertex = /* glsl */ `
  #include <project_vertex>
  #ifdef USE_INSTANCING
    vec3 roomPoint = (modelMatrix * (instanceMatrix * vec4(transformed,1.))).xyz;
    vCampusRoom = vec4((roomPoint.xz - campusRoomRect.xy) * campusRoomRect.zw, campusRoomOrigin);
  #else
    vCampusRoom = vec4(0.,0.,-1.,0.);
  #endif
`
const fragment = /* glsl */ `
  #include <lights_fragment_end>
  // 一块楼板横跨教室与走廊。按实际表面位置裁掉墙外，首尾采样落在纹素中心。
  if (vCampusRoom.z >= 0. && all(greaterThanEqual(vCampusRoom.xy, vec2(0.))) &&
      all(lessThanEqual(vCampusRoom.xy, vec2(1.)))) {
    vec4 field = textureLod(campusRoomMap, vCampusRoom.zw + vCampusRoom.xy*campusRoomSpan, 0.);
    vec3 face = normal * mat3(viewMatrix);
    float windowFace = .29 + .71*max(0., .67*face.y + .74*dot(face.xz, field.ba*2.-1.));
    // 灯管位于头顶，墙面与板书还能接到相邻灯管和桌面的横向返光。
    float tubeFace = .23 + .77*max(0., face.y) + .24*(1.-abs(face.y));
    reflectedLight.indirectDiffuse += material.diffuseColor *
      (campusWindowLight*field.r*windowFace + campusTubeLight*field.g*tubeFace);
  }
`

const owners = new WeakMap()

// rooms 中每项含 minX/maxX/minZ/maxZ、windows、lamps。实例位置使用世界米制坐标。
export function createRoomLight(T, rooms) {
  if (!Array.isArray(rooms) || !rooms.length) throw new TypeError('需要至少一间教室的采光范围')
  const unique = new Map(), tiles = new Map()
  for (const room of rooms) {
    if (![room?.minX, room?.maxX, room?.minZ, room?.maxZ].every(Number.isFinite) ||
        room.maxX <= room.minX || room.maxZ <= room.minZ) throw new RangeError('教室采光范围无效')
    const w = room.maxX - room.minX, d = room.maxZ - room.minZ
    const windows = localSources(room.windows, room, true), lamps = localSources(room.lamps, room, false)
    const key = JSON.stringify([w, d, windows, lamps], (_, n) => typeof n === 'number' ? Math.round(n*1000) : n)
    if (!unique.has(key)) unique.set(key, { w, d, windows, lamps })
    tiles.set(room, unique.get(key))
  }
  const cols = Math.ceil(Math.sqrt(unique.size)), rows = Math.ceil(unique.size / cols)
  const sx = cols*width, sz = rows*depth
  const pixels = new Uint8Array(sx*sz*4)
  let index = 0
  for (const tile of unique.values()) {
    tile.left = (index % cols) * width
    tile.top = Math.floor(index++ / cols) * depth
    bake(pixels, sx, tile)
  }
  const map = new T.DataTexture(pixels, sx, sz)
  map.magFilter = map.minFilter = T.LinearFilter
  map.needsUpdate = true
  const sky = new T.Color(), lamps = new T.Color()
  const uniforms = {
    campusRoomMap: { value: map }, campusRoomSpan: { value: new T.Vector2((width-1)/sx, (depth-1)/sz) },
    campusWindowLight: { value: sky }, campusTubeLight: { value: lamps },
  }
  function update({ daylight, warm = 0 }, { cloud = 0, rain = 0, snow = 0 }, night = 1-daylight) {
    const amber = warm*(1-cloud)
    sky.setRGB(.77+.29*amber, .88-.15*amber, 1-.48*amber)
      .multiplyScalar(daylight * (.52-.16*cloud-.07*rain+.06*snow))
    lamps.setRGB(1, .84, .62).multiplyScalar(.8*night)
  }
  const bound = new Set()
  function release({ target }) {
    target.removeEventListener('dispose', release)
    bound.delete(target)
    if (!bound.size) map.dispose()
  }
  function bind(mesh, instances) {
    const mat = mesh?.material
    if (!mesh?.isInstancedMesh || !Array.isArray(instances) || instances.length !== mesh.count)
      throw new TypeError('采光绑定需要实例批次及等长的房间表')
    if (!mat?.isMeshLambertMaterial && !mat?.isMeshPhongMaterial && !mat?.isMeshStandardMaterial)
      throw new TypeError('室内采光需要 Lambert、Phong 或 Standard 材质')
    if (mesh.geometry.hasAttribute('campusRoomRect') || (owners.has(mat) && owners.get(mat) !== map))
      throw new Error('不能重复绑定实例或让同一材质使用多份采光图')
    const rect = new Float32Array(mesh.count*4), origin = new Float32Array(mesh.count*2)
    for (let i = 0; i < mesh.count; i++) {
      const room = instances[i]
      if (room == null) {
        origin[i*2] = -1
        continue
      }
      const tile = tiles.get(room)
      if (!tile) throw new Error('实例未在采光范围中登记')
      rect.set([room.minX, room.minZ, 1/tile.w, 1/tile.d], 4*i)
      origin.set([(tile.left+.5)/sx, (tile.top+.5)/sz], 2*i)
    }
    // 单位盒在不同批次间共享。实例属性只属于当前批次，不能改动原几何。
    mesh.geometry = mesh.geometry.clone()
    mesh.geometry.setAttribute('campusRoomRect', new T.InstancedBufferAttribute(rect, 4))
    mesh.geometry.setAttribute('campusRoomOrigin', new T.InstancedBufferAttribute(origin, 2))
    if (bound.has(mat)) return
    const compile = mat.onBeforeCompile, key = mat.customProgramCacheKey()
    mat.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer)
      if (!shader.vertexShader.includes('#include <project_vertex>') ||
          !shader.fragmentShader.includes('#include <lights_fragment_end>')) throw new Error('材质缺少室内采光插入点')
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = 'attribute vec4 campusRoomRect; attribute vec2 campusRoomOrigin; varying vec4 vCampusRoom;\n' +
        shader.vertexShader.replace('#include <project_vertex>', vertex)
      shader.fragmentShader = 'uniform sampler2D campusRoomMap; uniform vec2 campusRoomSpan;\n' +
        'uniform vec3 campusWindowLight, campusTubeLight; varying vec4 vCampusRoom;\n' +
        shader.fragmentShader.replace('#include <lights_fragment_end>', fragment)
    }
    mat.customProgramCacheKey = () => 'room-light/' + key
    mat.needsUpdate = true
    bound.add(mat)
    owners.set(mat, map)
    mat.addEventListener('dispose', release)
  }
  return { bind, update, map }
}
