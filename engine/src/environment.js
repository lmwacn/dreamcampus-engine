import { scatter } from './debris.js'
import { plantTrees } from './planting.js'
import { leafMotion } from './leafMotion.js'
export { createFootsteps } from './footsteps.js'
export { createSnowTracks } from './snowTracks.js'
export { rainOnGlass } from './glassRain.js'

// 由宿主传入 Three.js，避免打包第二份渲染器。
export const seasons = Object.freeze({ spring: '春', summer: '夏', autumn: '秋', winter: '冬' })
export const weatherNames = Object.freeze({
  sunny: '晴天',
  cloudy: '阴天',
  rain: '下雨',
  snow: '下雪',
  after: '雨后',
})

// 线性 RGB 倍率，保留不同树种原本的色差。
const tints = {
  spring: [1.34, 1.23, 0.82],
  summer: [1, 1, 1],
  autumn: [2.42, 0.78, 0.38],
  winter: [1.03, 0.72, 0.87],
}
const grassColour = { spring: 0.35, summer: 0, autumn: -0.45, winter: -1 }

// 供室外斜屋面、树篱、栏杆、桌椅等独立材质复用。世界坐标下的斑纹不会随相机漂移。
// 读几何朝向决定能否存雪，再以法线贴图的细节打散边缘，防止带凹凸的立面整体发白。
export function snowOnTop(shader, snowUniform, strength = 1) {
  const chunk = '#include <normal_fragment_maps>'
  if (
    !shader.fragmentShader.includes(chunk) ||
    !Number.isFinite(snowUniform?.value) ||
    !(strength >= 0 && strength <= 1) ||
    shader.uniforms.campusFrost
  ) {
    throw new TypeError('挂雪需要独立的受光材质、积雪 uniform 及 0 到 1 之间的强度')
  }
  shader.uniforms.campusFrost = snowUniform
  shader.uniforms.campusHold = { value: strength }
  shader.fragmentShader =
    `
    uniform float campusFrost, campusHold;
    float campusSnowGrain(vec2 p){
      vec3 q = fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
      q += dot(q,q.yzx+33.33);
      return fract((q.x+q.y)*q.z);
    }
    float campusSnowPatch(vec2 p){
      vec2 b = floor(p), f = fract(p);
      f=f*f*(3.-2.*f);
      return mix(mix(campusSnowGrain(b), campusSnowGrain(b+vec2(1.,0.)),f.x),
                 mix(campusSnowGrain(b+vec2(0.,1.)), campusSnowGrain(b+1.),f.x), f.y);
    }
  ` +
    shader.fragmentShader.replace(
      chunk,
      `
    float campusSlope = (normal * mat3(viewMatrix)).y;
    ${chunk}
    if (campusFrost>0. && campusSlope>.23) {
      vec3 world = cameraPosition - vViewPosition * mat3(viewMatrix);
      vec2 spot = world.xz+world.y*vec2(.77,-.45);
      float patchiness = .56*campusSnowPatch(spot*1.62) + .30*campusSnowPatch(spot*6.7)
                        + .14*campusSnowPatch(spot*24.3);
      float upward = (normal * mat3(viewMatrix)).y;
      float hold = campusHold*smoothstep(.23,.9,campusSlope)*(.84+.16*max(0.,upward));
      float powder = smoothstep(.11,.48,1.24*campusFrost*hold-.77*patchiness);
      vec3 ice = vec3(.79,.845,.89)*(.83+.19*patchiness);
      diffuseColor.rgb = mix(diffuseColor.rgb,ice,powder*.95);
      #ifdef STANDARD
        roughnessFactor = mix(roughnessFactor,.89,powder);
      #endif
    }
  `,
    )
}

function generator() {
  let seed = 721
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
}

function flakeMap(T) {
  const data = new Uint8Array(16 * 16 * 4)
  for (let i = 0; i < 256; i++) {
    const radius = Math.hypot((i % 16) - 7.5, Math.floor(i / 16) - 7.5)
    data.set([255, 255, 255, 255 * Math.max(0, Math.min(1, (8 - radius) / 4))], 4 * i)
  }
  const map = new T.DataTexture(data, 16, 16)
  map.magFilter = map.minFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

// 在相机周围循环复用世界坐标中的粒子。移动相机时只替换越界的部分。
function precipitation(T, snow, heightAt, skyClock, lamps) {
  const random = generator(),
    count = snow ? 3200 : 3900
  const seeds = Float32Array.from({ length: count * 4 }, random)
  const geometry = new T.BufferGeometry()
  const attr = new T.BufferAttribute(new Float32Array(count * (snow ? 3 : 6)), 3)
  attr.setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position', attr)
  const colors = new T.BufferAttribute(new Float32Array(attr.count * 4), 4)
  colors.setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('color', colors)
  const common = { transparent: true, depthWrite: false, fog: true, vertexColors: true }
  const object = snow
    ? new T.Points(
        geometry,
        new T.PointsMaterial({ ...common, size: 0.052, map: flakeMap(T), opacity: 0.86 }),
      )
    : new T.LineSegments(
        geometry,
        new T.LineBasicMaterial({ ...common, color: 0xc4d6e5, opacity: 0.56 }),
      )
  if (snow) {
    // 雪片越大下落越快，限制近镜头的光斑大小。
    object.material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <logdepthbuf_vertex>',
        `gl_PointSize = min(14., gl_PointSize * (.4 + .83 * color.a));
         #include <logdepthbuf_vertex>`,
      )
    }
  }
  object.name = snow ? 'snow' : 'rain'
  object.frustumCulled = false
  object.visible = false
  const wrap = (p, center, width) => p - width * Math.round((p - center) / width)
  const local = []
  function move({ x, y, z }, time, amount) {
    const day = skyClock ? skyClock.daylight : 1
    const dusk = skyClock ? skyClock.warm : 0
    const night = 1 - day
    const red = 0.073 + 0.927 * day
    const green = 0.117 + 0.883 * day - dusk * 0.11 * day
    const blue = 0.205 + 0.795 * day - dusk * 0.25 * day
    local.length = 0
    if (night > 0) {
      for (const lamp of lamps) {
        if ((lamp[0] - x) ** 2 + (lamp[1] - z) ** 2 < (lamp[2] + 15) ** 2 && lamp[3] > y - 9)
          local.push(lamp)
      }
    }
    // 阵风位移及其导数共用相位，雨丝方向与实际运动相符。
    const phase = time * 0.83
    const drift = (snow ? 0.38 : 1.36) * time + Math.sin(phase) * 0.73
    const cross = 0.66 * Math.sin(time * 0.67)
    const vx = 1.36 + 0.73 * 0.83 * Math.cos(phase)
    const vz = 0.66 * 0.67 * Math.cos(time * 0.67)
    const intensity = 0.85 + 0.15 * Math.sin(phase * 0.68)
    let n = 0
    for (let i = 0; i < seeds.length; i += 4) {
      const a = seeds[i],
        b = seeds[i + 1],
        d = seeds[i + 2],
        size = seeds[i + 3]
      // 以固定种子分批入场，不让整场雨雪像一层半透明薄膜。
      const weight = smooth(0, 0.22, amount * 1.22 - ((a * 113) % 1))
      if (weight <= 0) continue
      const vxScale = 0.8 + size * 0.4
      const wave = time * (1.1 + size) + 30 * d
      const px = wrap(30 * a + drift * vxScale + (snow ? 0.32 * Math.sin(wave) : 0), x, 30)
      const pz = wrap(30 * d + cross + (snow ? 0.2 * Math.cos(wave + a) : 0), z, 30)
      const speed = snow ? 0.58 + size * 1.02 : 6.4 + size * 3.2
      const py = wrap(16 * b - time * speed, y, 16)
      const dist2 = (px - x) ** 2 + (pz - z) ** 2 + (py - y) ** 2
      if (dist2 > 225 || dist2 < 0.12) continue
      const surface = heightAt(px, pz)
      const depth = surface - py
      if (depth > 0 && (snow || depth > speed * 0.16 || dist2 > 90 || surface > y + 0.3)) continue
      // 仅检查与视点周围降水范围相交的灯。光束朝下展开，靠近灯头亮、远处渐暗。
      let glow = 0
      for (const lamp of local) {
        const drop = lamp[3] - Math.max(surface, py)
        if (drop < -0.45 || drop > 12) continue
        const radius = Math.min(lamp[2], 1 + 0.89 * drop)
        const edge = 1 - ((lamp[0] - px) ** 2 + (lamp[1] - pz) ** 2) / (radius * radius)
        if (edge > 0)
          glow = Math.max(glow, (edge * edge * smooth(-0.45, 0.06, drop)) / (1 + 0.052 * drop * drop))
      }
      glow *= night * (snow ? 1.12 : 1.8)
      const cr = red + glow,
        cg = green + glow * 0.72,
        cb = blue + glow * 0.39
      const fade = weight * Math.min(1, (225 - dist2) / 90, dist2) * intensity
      if (depth > 0) {
        // 根据下落轨迹回推落点。水滴以约 0.7 m/s 反弹，按重力落回原表面。
        const t = depth / speed
        const lift = 0.61 + 0.17 * size
        const h = t * (lift - 4.905 * t)
        if (h <= 0) continue
        const dx = px - t * (vx * vxScale - 0.47 * Math.sin(80 * a))
        const dz = pz - t * (vz - 0.47 * Math.cos(80 * a))
        if (Math.abs(heightAt(dx, dz) - surface) > 0.025) continue
        const top = surface + h + 0.003
        attr.setXYZ(n, dx, top, dz)
        colors.setXYZW(n++, cr, cg, cb, fade * 0.95)
        attr.setXYZ(n, dx + 0.009, top + 0.009, dz)
        colors.setXYZW(n++, cr, cg, cb, fade * 0.37)
        continue
      }
      attr.setXYZ(n, px, py, pz)
      // 雪片翻转时可见面积缓慢变小，和左右摆动保持不同的相位。
      const tilt = snow ? 0.83 + 0.17 * Math.cos(1.6 * wave + 11 * b) : 1
      colors.setXYZW(n++, cr, cg, cb, fade * (0.43 + 0.57 * size) * tilt)
      if (!snow) {
        const exposure = (0.013 + b * 0.013) * (0.58 + 0.42 * smooth(1, 32, dist2))
        attr.setXYZ(n, px - vx * vxScale * exposure, py + speed * exposure, pz - vz * exposure)
        colors.setXYZW(n++, cr, cg, cb, fade * 0.12)
      }
    }
    colors.needsUpdate = true
    geometry.setDrawRange(0, n)
    attr.needsUpdate = true
  }
  return { object, move }
}

function smooth(a, b, t) {
  const u = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return u * u * (3 - 2 * u)
}

// 从当前画面出发，先变天再降水，最后湿地、积雪。放晴时反向错开。
function weatherState(weather) {
  return {
    cloud: Number(weather !== 'sunny' && weather !== 'damp'),
    wet: weather === 'damp' ? 0.5 : Number(weather === 'rain' || weather === 'after'),
    snow: Number(weather === 'snow'),
    rainCloud: Number(weather === 'rain'),
    rain: Number(weather === 'rain'),
    flakes: Number(weather === 'snow'),
  }
}
const timing = {
  cloud: [
    [0, 0.62],
    [0.21, 1],
  ],
  // 先有厚云，再看见雨丝。雨停后，云底的暗部比末几滴雨多保留一会儿。
  rainCloud: [
    [0, 0.16],
    [0.09, 0.69],
  ],
  wet: [
    [0.23, 1],
    [0.16, 1],
  ],
  snow: [
    [0.31, 1],
    [0.08, 0.8],
  ],
  rain: [
    [0.12, 0.72],
    [0, 0.45],
  ],
  flakes: [
    [0.14, 0.8],
    [0, 0.48],
  ],
}
const weatherKeys = Object.keys(timing)

// 反射相机只在天光或地表有可见变化时重拍。两端各自成档，第一层水膜出现
// 和完全干燥的那一帧都能被识别，停雨但云层尚未散开时也能跟随天空。
export function reflectionPhase(climate) {
  let phase = 0
  for (const key of weatherKeys) {
    const amount = climate[key]
    if (!Number.isFinite(amount) || amount < 0 || amount > 1)
      throw new RangeError('反射气象分量必须在 0 到 1 之间 ' + key)
    const band = amount === 0 ? 0 : 1 + Math.floor(7 * amount)
    phase = phase * 9 + band
  }
  return phase
}

// 叶簇在世界空间中分批萌发和退去。不同高度、不同枝条的节奏错开，
// 让相机走动时叶片依然附在同一个枝头。保留学校原有的叶脉与风动着色。
function staggerBranches(mat, coverage, colour, depth = false) {
  const compile = mat.onBeforeCompile
  const key = mat.customProgramCacheKey
  const oldKey = key.call(mat)
  mat.customProgramCacheKey = () => oldKey + '/season'
  mat.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer)
    if (shader.uniforms.campusLeafCover) return
    shader.uniforms.campusLeafCover = coverage
    if (!depth) shader.uniforms.campusLeafGold = colour
    // 阴影相机也使用相同的世界坐标，防止第一片新叶出现时整树投影跳出。
    if (depth) {
      shader.vertexShader =
        'varying vec3 campusTwig;\n' +
        shader.vertexShader.replace(
          '#include <project_vertex>',
          `#include <project_vertex>
         vec4 campusPosition = vec4(transformed,1.);
         #ifdef USE_INSTANCING
           campusPosition = instanceMatrix * campusPosition;
         #endif
         campusTwig = (modelMatrix * campusPosition).xyz;`,
        )
      shader.fragmentShader = 'varying vec3 campusTwig;\n' + shader.fragmentShader
    }
    const chunk = depth ? '#include <alphamap_fragment>' : '#include <color_fragment>'
    // 同棵树的枝簇有相似的变色倾向，相邻树冠保留青黄、赭红之间的差异。
    const pigment = depth
      ? ''
      : `
       if(campusLeafGold>0.){
         vec3 p=cameraPosition-vViewPosition*mat3(viewMatrix);
         float canopy=sin(.298*p.x+.418*p.z)+.62*sin(.52*p.x-.216*p.z);
         float hue=.55*canopy+.31*sin(dot(p,vec3(1.35,1.74,.76)))+.14*sin(4.4*p.y+.53*p.x);
         vec3 copper=mix(vec3(.59,1.26,1.16),vec3(1.34,.55,.71),smoothstep(-1.03,1.07,hue));
         diffuseColor.rgb*=mix(vec3(1.),copper,campusLeafGold);
       }`
    shader.fragmentShader =
      'uniform float campusLeafCover;\n' +
      (depth ? '' : 'uniform float campusLeafGold;\n') +
      shader.fragmentShader.replace(
        chunk,
        `${chunk}
       if (campusLeafCover < 1.) {
         vec3 twigPos = ${depth ? 'campusTwig' : 'cameraPosition - vViewPosition * mat3(viewMatrix)'};
         vec3 phases = sin(twigPos.xyz * vec3(3.1,4.8,2.7) + twigPos.zxy * 1.9);
         float cluster = dot(phases,vec3(.12,.10,.11)) + .5;
         cluster += .087*sin(dot(twigPos,vec3(13.,9.,17.))) + .07*sin(twigPos.y*31.);
         float tree = sin(dot(twigPos.xz,vec2(.371,.263))) + .56*sin(dot(twigPos.xz,vec2(-.237,.42)));
         float progress = campusLeafCover + .43*tree*campusLeafCover*(1.-campusLeafCover);
         // 多个正弦相加的取值集中在中段。摊开这段阈值，避免大半个树冠同时消失。
         float threshold = smoothstep(.095,.905,cluster);
         float unfold = smoothstep(threshold-.11,threshold+.11,1.22*progress-.11);
         diffuseColor.a *= unfold;
       }${pigment}`,
      )
  }
  mat.needsUpdate = true
  return () => {
    mat.onBeforeCompile = compile
    mat.customProgramCacheKey = key
    mat.needsUpdate = true
  }
}

export function createEnvironment(
  T,
  scene,
  {
    foliage = [],
    deciduous = [],
    crowns = [],
    trees = [],
    litter = [],
    leaves = [],
    heightAt = () => 0,
    leafFloor = heightAt,
    skyClock,
    lamps = [],
  } = {},
) {
  for (const lamp of lamps) {
    if (lamp.length !== 4 || !lamp.every(Number.isFinite) || lamp[2] <= 0)
      throw new TypeError('灯位须为 [x, z, 光照半径, 灯头标高]')
  }
  for (const site of litter) {
    const [x, y, z, kind = 'paper'] = site
    if (![x, y, z].every(Number.isFinite) || !['paper', 'receipt', 'wrapper', 'cap'].includes(kind))
      throw new TypeError('杂物落点须为 [x, y, z]，可追加 paper、receipt、wrapper 或 cap')
  }
  if (!Array.isArray(trees)) throw new TypeError('trees 须为树木数组')
  const climate = weatherState('sunny')
  const grove = trees.length ? plantTrees(T, scene, trees, climate) : null
  if (grove) {
    deciduous = [...deciduous, grove.material]
    crowns = [...crowns, ...grove.crowns]
  }
  const originals = new Map()
  const branches = new Map()
  const coverage = { value: 1 }
  const colour = { value: 0 }
  for (const mat of new Set(deciduous))
    branches.set(mat, {
      opacity: mat.opacity,
      visible: mat.visible,
      restore: staggerBranches(mat, coverage, colour),
    })
  for (const mat of [...foliage, ...branches.keys()]) originals.set(mat.color, mat.color.clone())
  const shadowCasters = []
  const depths = new Map()
  scene.traverse((obj) => {
    const mat = obj.material
    if (!obj.castShadow || !branches.has(mat) || obj.customDepthMaterial) return
    if (!depths.has(mat)) {
      const depth = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking })
      if (grove?.material === mat) depth.onBeforeCompile = grove.bend
      staggerBranches(depth, coverage, colour, true)
      depths.set(mat, depth)
    }
    obj.customDepthMaterial = depths.get(mat)
    shadowCasters.push(obj)
  })
  const group = new T.Group()
  group.name = 'campus-environment'
  const loose = leaves.length ? scatter(T, group, leaves, true) : null
  const paper = litter.length ? scatter(T, group, litter, false) : null
  scene.add(group)
  const effects = new Map()
  const releaseShade = skyClock?.bindCloudShade(T, scene)
  const density = { spring: 0.08, summer: 0.14, autumn: 1, winter: 0.38 }
  let forecast = 'sunny',
    front,
    time = 0,
    target = 'summer',
    animation,
    particles
  let tint = tints.summer,
    cover = 1,
    autumn = 0,
    fraction = density.summer
  function paint(rgb, amount, ground, grass) {
    tint = rgb
    climate.grass = grass
    colour.value = smooth(tints.spring[0], tints.autumn[0], rgb[0])
    coverage.value = cover = amount
    fraction = ground
    for (const [color, base] of originals)
      color.setRGB(base.r * rgb[0], base.g * rgb[1], base.b * rgb[2])
    for (const [mat, base] of branches) {
      mat.visible = base.visible && amount > 0
      mat.opacity = base.opacity * (0.92 + 0.08 * amount)
    }
  }
  function wetLitter() {
    // 低洼处湿透的纸和枯叶颜色加深。薄雪中保留卷起的边缘，厚雪下逐批掩埋。
    const { wet, snow } = climate
    loose?.(wet, fraction * (1 - .96 * smooth(.15, 1, snow)))
    paper?.(wet, 1 - smooth(.27, .96, snow))
  }
  function change(season, weather, animate) {
    if (!Object.hasOwn(seasons, season) || (weather !== 'damp' && !Object.hasOwn(weatherNames, weather)))
      throw new RangeError('未知季节或天气 ' + season + '/' + weather)
    if (!animate || weather !== forecast) {
      forecast = weather
      const end = weatherState(weather)
      front = animate ? { start: { ...climate }, end, t: 0 } : null
      if (!animate) {
        Object.assign(climate, end)
        for (const effect of effects.values()) effect.object.visible = false
      }
    }
    if ((weather === 'rain' || weather === 'snow') && !effects.has(weather)) {
      const effect = precipitation(T, weather === 'snow', heightAt, skyClock, lamps)
      effects.set(weather, effect)
      group.add(effect.object)
    }
    if (animate && season === target) return
    animation = animate
      ? { t: 0, tint, cover, fraction, grass: climate.grass, autumn, started: false }
      : null
    target = season
    if (!animation) {
      particles?.clear()
      autumn = Number(target === 'autumn')
      paint(tints[target], target === 'winter' ? 0 : 1, density[target], grassColour[target])
      wetLitter()
    }
  }
  function advance(camera, dt) {
    const winter = target === 'winter',
      growing = target === 'spring' || (target === 'summer' && animation.cover < 0.5)
    const falling = winter || (target === 'autumn' && animation.cover > 0.28)
    const state = animation
    state.t = Math.min(1, state.t + dt / 8)
    const t = state.t
    const mix = (a, b, u) => a + (b - a) * u
    const rgb = tints[target].map((end, i) => {
      if (winter && t < 0.4) return mix(state.tint[i], tints.autumn[i], smooth(0, 0.4, t))
      if (winter) return mix(tints.autumn[i], end, smooth(0.55, 1, t))
      return mix(state.tint[i], end, smooth(0, 0.84, t))
    })
    // 从繁茂季节直接切到春天，仍保留一部分原叶，避免整条街突然退成光杆。
    // 枝尖先抽芽，大叶片渐次展开。中段用较匀的速度，收尾仍然减速。
    const start = winter ? 0.21 : growing ? 0.16 : 0.08
    const phase = Math.max(0, Math.min(1, (t - start) / (0.98 - start)))
    const leafTime = mix(phase, smooth(0, 1, phase), 0.35)
    const amount =
      target === 'spring'
        ? mix(state.cover * (1 - 0.62 * smooth(0, 0.35, t)), 1, leafTime)
        : mix(state.cover, winter ? 0 : 1, leafTime)
    autumn = mix(
      state.autumn,
      Number(target === 'autumn'),
      target === 'autumn' ? smooth(0.61, 1, t) : smooth(0, 0.38, t),
    )
    paint(
      rgb,
      amount,
      mix(state.fraction, density[target], smooth(falling ? 0.36 : 0, 1, t)),
      mix(state.grass, grassColour[target], smooth(0.06, 0.94, t)),
    )
    if (crowns.length && !state.started && (particles || growing || falling)) {
      particles ??= leafMotion(T, group, crowns, leafFloor)
      particles.start(camera.position, time, growing, falling)
      state.started = true
    }
    if (t >= 1) {
      paint(tints[target], winter ? 0 : 1, density[target], grassColour[target])
      animation = null
    }
  }
  change('summer', 'sunny', false)
  return {
    set(season, weather) {
      change(season, weather, false)
    },
    transition(season, weather) {
      change(season, weather, true)
    },
    climate,
    get changingWeather() {
      return !!front
    },
    get transitioning() {
      return !!animation
    },
    update(camera, dt, indoors = false) {
      if (!Number.isFinite(dt) || dt < 0) throw new RangeError('时间增量须为有限非负秒数')
      const changing = animation || front
      if (animation) advance(camera, dt)
      if (front) {
        front.t = Math.min(1, front.t + dt / 5)
        for (const k of weatherKeys) {
          const from = front.start[k],
            to = front.end[k]
          const [a, b] = timing[k][Number(to < from)]
          climate[k] = from + (to - from) * smooth(a, b, front.t)
        }
        // 晴天融雪后，先露出湿润路面再晾干。按已积雪量计算，切到下雨时不再叠加水量。
        if (front.start.snow > front.end.snow && front.end.wet === 0) {
          const film = 0.39 * front.start.snow * smooth(0.1, 0.67, front.t) * (1 - smooth(0.71, 1, front.t))
          climate.wet += (1 - climate.wet) * film
        }
        if (front.t >= 1) front = null
      }
      // 多校区可能共用时钟。每帧同步当前场景，避免返回已缓存的晴天校区仍挂着雨云。
      const bank = skyClock?.uniforms?.campusRainCloud
      if (bank) bank.value = climate.rainCloud
      if (changing) wetLitter()
      time += dt
      grove?.update(dt)
      if (autumn > 0 && crowns.length) particles ??= leafMotion(T, group, crowns, leafFloor)
      let falling =
        particles?.update(camera.position, time, autumn * (1 - climate.snow), indoors) ?? false
      for (const [key, effect] of effects) {
        const amount = key === 'rain' ? climate.rain : climate.flakes
        effect.object.visible = !indoors && amount > 0
        if (effect.object.visible) {
          effect.move(camera.position, time, amount)
          falling = true
        }
      }
      return !!animation || !!front || falling
    },
    dispose() {
      releaseShade?.()
      for (const [color, base] of originals) color.copy(base)
      for (const [mat, base] of branches) {
        base.restore()
        mat.opacity = base.opacity
        mat.visible = base.visible
      }
      for (const obj of shadowCasters) obj.customDepthMaterial = undefined
      for (const depth of depths.values()) depth.dispose()
      grove?.dispose()
      group.removeFromParent()
      for (const child of group.children) {
        child.geometry.dispose()
        child.material.map?.dispose()
        child.material.dispose()
        if (child.isInstancedMesh) child.dispose()
      }
    },
  }
}
