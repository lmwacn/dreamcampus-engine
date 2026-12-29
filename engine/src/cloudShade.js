import { sampleVertexColors } from './quality.js'

// 一张小图记录各处太阳被遮住的比例与校园中心之差。路面、立面和树冠从同一世界位置
// 取值。网格中央的间距约 16 米，越过校界后渐疏，不随相机平移或转头。
const size = 25
const scale = 180
export const cloudBase = 960
const axes = Array.from({ length: size }, (_, i) => {
  const s = (2 * i) / (size - 1) - 1
  return Math.abs(s) === 1 ? 0 : (scale * s) / (1 - Math.abs(s))
})

const end = '#include <lights_fragment_end>'
const projection = `
  ${end}
  #if NUM_DIR_LIGHTS > 0 && NUM_POINT_LIGHTS == 0 && NUM_SPOT_LIGHTS == 0 && NUM_RECT_AREA_LIGHTS == 0
    if (campusCloudRay.z > 0.) {
      vec3 place = cameraPosition + geometryPosition * mat3(viewMatrix);
      vec2 foot = place.xz - place.y * campusCloudRay.xy;
      vec2 uv = .5 + ${(size - 1) / (2 * size)} * foot / (abs(foot) + ${scale}.);
      float shade = 1. + (128. - 255. * texture2D(campusCloudShade, uv).r) * campusCloudRay.z;
      reflectedLight.directDiffuse *= shade;
      reflectedLight.directSpecular *= shade;
    }
  #endif
`

// 不改全局 ShaderChunk，同一时钟下的校区可以共享材质。保留原有的树叶、室内采光、
// 双层阴影等处理，只改变直射分量。阴天、夜间及太阳低于地平线时不用此投影。
export function createCloudShade(T) {
  const values = new Uint8Array(size * size).fill(128)
  const field = new T.DataTexture(values, size, size, T.RedFormat)
  field.minFilter = field.magFilter = T.LinearFilter
  field.needsUpdate = true
  const ray = { value: new T.Vector3() }
  const texture = { value: field }
  const attached = new WeakMap()
  let users = 0
  const direction = [0, 0, 0]
  function update(sun, cover, beam, strength, sample) {
    const [x, y, z] = sun
    if (!strength) {
      ray.value.set(0, 0, 0)
      return
    }
    ray.value.set(x / y, z / y, strength / (127 * beam))
    let changed = false
    for (let j = 1; j < size - 1; j++) {
      const dz = z + (y * axes[j]) / cloudBase
      for (let i = 1; i < size - 1; i++) {
        const dx = x + (y * axes[i]) / cloudBase
        const inv = 1 / Math.sqrt(dx * dx + y * y + dz * dz)
        direction[0] = dx * inv
        direction[1] = y * inv
        direction[2] = dz * inv
        const k = j * size + i
        const value = 128 + Math.round(127 * (sample(direction) - cover))
        if (value !== values[k]) {
          values[k] = value
          changed = true
        }
      }
    }
    if (changed) field.needsUpdate = true
  }
  function attach(mat) {
    const entry = attached.get(mat)
    if (entry) {
      entry.users++
      return
    }
    const compile = mat.onBeforeCompile
    const cache = mat.customProgramCacheKey
    const key = cache.call(mat) + '/campus-cloud'
    function prepare(shader, renderer) {
      // 合批副本可能比底材多出顶点色。窗景等独立调用底材回调时仍按原材质处理。
      const material = this ?? mat
      compile.call(material, shader, renderer)
      if (material.vertexColors) sampleVertexColors(T, shader)
      // 覆面、格栅等派生材质会在编译时调用底材的回调，二者可能同时出现在场景里。
      if (shader.uniforms.campusCloudRay === ray || !shader.fragmentShader.includes(end)) return
      shader.uniforms.campusCloudRay = ray
      shader.uniforms.campusCloudShade = texture
      shader.fragmentShader =
        'uniform sampler2D campusCloudShade; uniform vec3 campusCloudRay;\n' +
        shader.fragmentShader.replace(end, projection)
    }
    attached.set(mat, { users: 1, compile, cache, prepare })
    mat.onBeforeCompile = prepare
    mat.customProgramCacheKey = () => key
    mat.needsUpdate = true
  }
  function bind(scene) {
    users++
    const materials = new Set()
    function add(mat) {
      if (mat?.isMeshLambertMaterial || mat?.isMeshStandardMaterial || mat?.isMeshPhongMaterial)
        materials.add(mat)
    }
    scene.traverse(({ material }) => {
      if (Array.isArray(material)) material.forEach(add)
      else add(material)
    })
    for (const mat of materials) attach(mat)
    let disposed = false
    return () => {
      if (disposed) return false
      disposed = true
      for (const mat of materials) {
        const entry = attached.get(mat)
        if (!entry || --entry.users) continue
        if (mat.onBeforeCompile === entry.prepare) {
          mat.onBeforeCompile = entry.compile
          mat.customProgramCacheKey = entry.cache
          mat.needsUpdate = true
        }
        attached.delete(mat)
      }
      materials.clear()
      if (--users) return false
      field.dispose()
      return true
    }
  }
  return { update, bind }
}
