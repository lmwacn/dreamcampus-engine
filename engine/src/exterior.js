import { skyShader } from './sky.js'
import { groundPattern, groundWater, groundSnow } from './groundWeather.js'
import { rainOnGlass } from './glassRain.js'
import { reflectionPhase } from './environment.js'
import { createFacadeMirror, facadeReflection, facadeState, facadeUniforms, glassOptics } from './glazing.js'

// 材质只按场地明确指定的用途处理。纹理尺度跟随世界坐标（米），移动或转头时不滑动。
const field = /* glsl */ `
  uniform float campusWet, campusSnow;
  float campusGroundSlope(vec3 p) {
    vec3 area = cross(dFdx(p), dFdy(p));
    return area.y * inversesqrt(max(1.e-24, dot(area, area)));
  }
  vec2 faceUV(vec3 p, vec3 n) {
    return vec2(abs(n.x) > abs(n.z) ? p.z : p.x, p.y);
  }
  float grainAt(vec2 p, float size) {
    vec2 span = p/size;
    float fade = 1.-smoothstep(.48,1.6,max(fwidth(span.x),fwidth(span.y)));
    return (campusGroundHash(floor(span))-.5)*fade;
  }
`
const ground = {
  paving: /* glsl */ `
    vec2 uv = campusPoint.xz;
    vec2 slab = uv / vec2(.75,.60);
    vec2 pixel = max(fwidth(slab),vec2(.0002));
    vec2 edge = abs(fract(slab+.5)-.5);
    vec2 seam = (1.-smoothstep(.003-.48*pixel,.003+.48*pixel,edge))*min(vec2(1.),.009/pixel);
    float joint = .45 * max(seam.x,seam.y);
    float grain = .16*grainAt(uv,.012)+.25*grainAt(uv,.005);
    float tint = .91+.14*campusGroundHash(floor(slab))+.07*campusGroundNoise(uv*2.1);
    diffuseColor.rgb *= (tint+grain)*(1.-joint);
    vec2 water = vec2(0.);
    if (campusWet>0. || campusSnow>0.) {
      float slope = campusGroundSlope(campusPoint);
      float top = smoothstep(.54,.96,slope);
      // 低洼积水，砖缝与粗糙处先吸水。薄雪从缝里堆起，融雪时先露出大块石面。
      float basin = .61*campusGroundNoise(uv*.37)+.39*campusGroundNoise(uv*1.23);
      float depth = basin+.29*joint-.23*grain;
      float snow = campusSnowCover(campusSnow,depth+.13,top,vec3(.24,.75,.45));
      if (campusWet>0.) {
        float level = depth-.71*(1.-campusWet);
        water = campusWaterBands(level,vec4(-.24,.38,.57,.63),min(.073,.42*fwidth(level)));
        water *= campusWet*vec2(top,smoothstep(.985,.9998,slope))*(1.-snow);
        diffuseColor.rgb *= 1.-.38*water.x-.23*water.y;
      }
      if (campusSnow>0.) {
        vec3 frost = vec3(.81,.85,.89)*(1.+.3*grain+.093*(basin-.5));
        diffuseColor.rgb = campusSnowSurface(diffuseColor.rgb,frost,snow,campusSnow,top);
      }
    }
  `,
  lawn: /* glsl */ `
    vec2 uv = campusPoint.xz;
    float grassPatch = campusGroundNoise(uv*.67)*.49+campusGroundNoise(uv*3.8)*.33+campusGroundNoise(uv*12.)*.18;
    float grass = .58+.71*grassPatch+.54*grainAt(uv,.024)+.31*grainAt(uv,.009);
    vec3 soil = mix(vec3(1.18,.86,.66),vec3(.92,1.1,.98),smoothstep(.19,.53,grassPatch));
    diffuseColor.rgb *= soil*grass*(1.-.22*campusWet);
    if (campusSnow>0.) {
      float top = smoothstep(.46,.89,campusGroundSlope(campusPoint));
      float cover = campusSnowCover(campusSnow,.28+grassPatch,top,vec3(.24,.68,.4));
      vec3 frost = vec3(.82,.87,.92)*(.85+.14*grass);
      diffuseColor.rgb = campusSnowSurface(diffuseColor.rgb,frost,cover,campusSnow,top);
    }
  `,
  facade: /* glsl */ `
    vec2 uv = faceUV(campusPoint, abs(normalize(cross(dFdx(campusPoint),dFdy(campusPoint)))));
    float trace = campusGroundNoise(uv*vec2(5.4,.53))*.5+campusGroundNoise(uv*vec2(1.2,.14))*.5;
    float shade = .84+.19*trace+.11*grainAt(uv,.019);
    diffuseColor.rgb *= shade*(1.-.095*campusWet*trace);
  `,
}
// 模板直接复用天际色和半球光。只在湿地上按视角混合，不分配额外的镜像目标。
const wetGlint = /* glsl */ `
  if (campusWet>0.) {
    float waterPixel = length(fwidth(campusPoint.xz));
    if (water.x>.001) {
      vec3 eye = normalize(cameraPosition-campusPoint);
      vec3 wave = vec3(0.);
      if (campusStorm>0. && water.y>.01 && waterPixel<.065)
        wave = campusRainRing(campusPoint.xz,campusRainTime,waterPixel)*campusStorm*water.y;
      float cosine = clamp(eye.y+.12*dot(eye.xz,wave.xy),0.,1.);
      vec3 ambient = reflectedLight.indirectDiffuse/max(diffuseColor.rgb,vec3(.013));
      vec3 skyLight = mix(horizon,ambient,smoothstep(.02,.74,cosine));
      float glint = (.032+.96*campusWaterFresnel(cosine))*(.12*water.x+.68*water.y);
      outgoingLight = mix(outgoingLight,skyLight,glint)*(1.+.163*wave.z);
    }
  }
`
const glass = live => /* glsl */ `
  vec3 N = inverseTransformDirection(normal,viewMatrix);
  vec2 mm = 1000.*faceUV(campusPoint,N);
  vec4 drop = campusGlassDrop(mm,clamp(.5*length(fwidth(mm)),.08,5.));
  vec3 ray = inverseTransformDirection(reflect(-normalize(vViewPosition),normal),viewMatrix);
  ray.xy += drop.xy*drop.z*vec2(.19,.13);
  float outside = smoothstep(-.08,.24,ray.y);
  float fresnel = campusGrazing(dot(normalize(vViewPosition),normal),3.);
  vec3 reflection = mix(vec3(.114,.135,.117)*campusDay,skyRadiance(normalize(ray)),outside);
  ${live ? 'reflection = campusFacadeReflection(reflection,campusPoint,N,.17+.21*drop.z);' : ''}
  vec3 glassTint = reflection*vec3(.22,.275,.30);
  float shade = .72+.28*campusGroundNoise(floor(mm/vec2(880.,3100.)));
  outgoingLight = outgoingLight*shade*(.65-.35*fresnel)+glassTint*(.58+1.5*fresnel);
  diffuseColor.a = campusGlassOpacity(.71*fresnel,diffuseColor.a);
  outgoingLight += drop.z*(.019+.15*campusDay)*max(0.,drop.w-drop.y);
`

// 可用于同一校园不同场地。材质由场地持有，销毁时恢复此前的着色器。
export function bindSurfaces(surfaces, sky, { T, clock, liveGlass = false } = {}) {
  const entries = new Map()
  for (const [key, list] of Object.entries(surfaces)) {
    if ((!Object.hasOwn(ground, key) && key !== 'glass') || !Array.isArray(list))
      throw new TypeError('未知的场地材质列表 ' + key)
    for (const mat of list) {
      if (!mat?.isMeshLambertMaterial && !mat?.isMeshPhongMaterial && !mat?.isMeshStandardMaterial)
        throw new TypeError(key + ' 需要 Lambert、Phong 或 Standard 材质')
      if (entries.has(mat)) throw new Error('同一材质不能绑定多个表面 ' + key)
      entries.set(mat, key)
    }
  }
  const wet = { value: 0 }, snow = { value: 0 }
  const live = liveGlass && surfaces.glass?.length ? facadeUniforms(T) : null
  let facade
  const restore = []
  for (const [mat, key] of entries) {
    const compile = mat.onBeforeCompile, previous = mat.customProgramCacheKey
    const program = previous.call(mat) + '/campus/' + key + (key === 'glass' && live ? '/live' : '')
    mat.customProgramCacheKey = () => program
    mat.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer)
      shader.uniforms.campusWet = wet
      shader.uniforms.campusSnow = snow
      const point = 'vec3 campusPoint = cameraPosition - vViewPosition * mat3(viewMatrix);\n'
      const pattern = key === 'paving' ? groundWater : groundPattern
      const snowLayer = key === 'paving' || key === 'lawn' ? groundSnow : ''
      shader.fragmentShader = pattern + snowLayer + field + shader.fragmentShader
      if (key === 'glass') {
        Object.assign(shader.uniforms, sky)
        if (live) Object.assign(shader.uniforms, live)
        rainOnGlass(shader, sky)
        const optics = glassOptics + (live ? facadeReflection : '')
        shader.fragmentShader = skyShader('cloud') + optics + shader.fragmentShader.replace(
          '#include <opaque_fragment>', point + glass(live) + '\n#include <opaque_fragment>',
        )
      } else {
        if (key === 'paving') {
          Object.assign(shader.uniforms, sky)
          shader.fragmentShader = 'uniform vec3 horizon; uniform float campusStorm, campusRainTime;\n' +
            shader.fragmentShader.replace('#include <opaque_fragment>', wetGlint + '\n#include <opaque_fragment>')
        }
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <color_fragment>', '#include <color_fragment>\n' + point + ground[key],
        )
      }
    }
    mat.needsUpdate = true
    restore.push(() => {
      mat.onBeforeCompile = compile
      mat.customProgramCacheKey = previous
      mat.needsUpdate = true
    })
  }
  return {
    update(climate) {
      wet.value = climate.wet
      snow.value = climate.snow
    },
    capture(renderer, scene, camera, climate) {
      if (!live) return
      facade ??= createFacadeMirror(T, renderer, { uniforms: live, eligible: obj => entries.get(obj.material) === 'glass' })
      const { width, height } = renderer.domElement
      facade.capture(scene, camera, width, height, facadeState(reflectionPhase(climate), climate.grass, clock.hour))
    },
    reset() { facade?.reset() },
    dispose() {
      facade?.dispose()
      for (const reset of restore) reset()
    },
  }
}
