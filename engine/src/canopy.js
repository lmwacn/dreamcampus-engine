import { readQuality } from './quality.js'

// 掠过草尖、树梢时，像素中心可能落在三角形之外。只在实际覆盖的子采样点
// 插值顶点色，避免颜色外推成负值或过曝。保留位置和纹理坐标原有的屏幕导数。
export function samplePlantColors(T, shader) {
  for (const stage of ['vertex', 'fragment']) {
    const key = 'color_pars_' + stage
    const source = stage + 'Shader'
    shader[source] = shader[source].replace(
      '#include <' + key + '>',
      T.ShaderChunk[key].replaceAll('varying ', 'centroid varying '),
    )
  }
}

// 以米为单位的生长差异。相邻的梢共享同一段偏冠，枝条自己的朝向再带来小幅变化。
// 不消耗树形生成器的随机序列，换季和增删远处树木都不改变同一根枝条。
export function shootVigor(x, y, z, azimuth) {
  return (
    0.51 * Math.sin(x * 1.17 + z * 0.61 + y * 1.56) +
    0.32 * Math.cos(z * 1.69 - x * 0.91 + y * 0.47) +
    0.17 * Math.sin(azimuth * 3 + y * 2.31)
  )
}

// 从阵风整体摆动逐步过渡到静止。各档不改变风速和相位，慢阵风每 16 周闭合。
const windRanges = { performance: [23, 68], natural: [39, 117], high: [52, 148] }

function windShader(quality, weather) {
  if (!Object.hasOwn(windRanges, quality)) throw new RangeError('不支持的画质 ' + quality)
  const [near, far] = windRanges[quality]
  const fast = quality === 'performance'
  return /* glsl */ `
  ${weather ? 'uniform float campusShower, campusSnowLoad;' : ''}
  vec3 bendShoot(vec3 p, float phase, float along, float amplitude) {
    // 锚点和静止的远景不需要计算风场，整块远景能跳过全部正弦运算。
    if (along<=0. || amplitude<=0.) return vec3(0.);
    float range = distance(p,cameraPosition);
    if (range>=${far}.) return vec3(0.);
    // 按视野中的摆幅减弱细颤，远处的小枝保留随阵风的整体弯曲。
    float angular = amplitude * projectionMatrix[1][1] / max(.1,range);
    float detail = smoothstep(.0014,.006,angular);
    float surge = sin(phase*.1875 - dot(p.xz,vec2(.079,.026)));
    float wave = phase - dot(p.xz,vec2(.316,.111)) + p.y*.143 + .56*surge;
    float breeze = sin(wave);
    ${fast ? 'float eddy = .41*surge; float flutter = 0.;' : `
    float eddy = sin(phase*2. - dot(p,vec3(.537,.483,-.362)) + .38*breeze);
    float fine = detail*(1.-smoothstep(9.,44.,range));
    float flutter = fine>0. ? fine*sin(phase*5. + dot(p,vec3(1.39,-1.27,1.679)) + eddy) : 0.;`}
    float gust = .73 + .27*surge;
    float reach = clamp(along,0.,1.);
    float scale = amplitude * mix(.42,1.,detail) * reach * (.24 + .76*reach) * (1.-smoothstep(${near}.,${far}.,range));
    eddy *= mix(.42,1.,detail);
    float push = (.91*breeze + .27*eddy + .139*flutter)*gust;
    vec3 motion = vec3(push, .142*flutter*gust - .119*push*push, .31*push + .327*eddy);
    ${weather ? `
    // 阵雨增强横风。积雪增加负载，压低自由端，同时抑制摆幅。
    motion *= 1. + .46*campusShower - .54*campusSnowLoad;
    motion.y -= .42*campusSnowLoad;` : ''}
    return scale*motion;
  }
`
}

export const canopyWind = windShader('natural', false)

// 与地表共用降雨强度和积雪量，天气过渡时无需重编译或逐树写入变换。
export function weatherWind(shader, shower, snowCover, quality = readQuality()) {
  if (!Number.isFinite(shower?.value) || !Number.isFinite(snowCover?.value))
    throw new TypeError('请传入降雨强度和积雪量的着色器参数')
  const wind = windShader(quality, true)
  shader.uniforms.campusShower = shower
  shader.uniforms.campusSnowLoad = snowCover
  return wind
}

// 像素覆盖的是叶簇在图集内的一格。缩小画面或斜看枝片时，即使在近处也逐渐合并叶脉。
// 传入 fwidth(uv) 乘图集列数和行数，需在 alpha 裁剪前计算。
export const canopyLight = /* glsl */ `
  float leafResolution(vec2 footprint, float reach) {
    return reach*(1.-smoothstep(.018,.105,max(footprint.x,footprint.y)));
  }

  // 同一片绿色枝梢，内层偏冷，透天光的薄叶偏黄。直接用已有叶色和枝梢朝向，
  // 不在屏幕上撒噪声。红叶、枯枝和白雪保留原来的底色。
  vec3 leafLayer(vec3 albedo, float open, float detail) {
    float green = smoothstep(.002,.055,albedo.g-max(albedo.r,albedo.b));
    vec3 tint = vec3(.16,.113,.035)+vec3(.24,.087,-.15)*detail;
    return albedo*(1.+(open-.58)*green*tint);
  }

  // 树梢退成一簇后不再计算独立亮点。半角趋近零时同时收掉逆光中心的白闪。
  float leafGlint(vec3 eye, vec3 n, vec3 sunDir, float detail, bool twoSided) {
    if (detail<=0.) return 0.;
    vec3 ray = eye+sunDir;
    float h = dot(n,ray);
    if (!twoSided) h = max(0.,h);
    float lobe = min(1.,h*h/max(.0004,dot(ray,ray)));
    lobe *= lobe;
    lobe *= lobe;
    return detail*lobe*lobe*lobe;
  }

  // 正背面共用投影后的入射量。只有眼睛和太阳分处叶片两侧时才增强透光，
  // 远景保留整簇的漫射和逆光，避免用尚未稳定的细法线算透射峰值。
  vec3 leafTransmission(vec3 albedo, vec3 eye, vec3 n, vec3 sunDir, vec3 sun, vec3 sky, float open, float detail) {
    float back = max(0.,-dot(eye,sunDir));
    float incidence = .5, rim = .5, through = 0.;
    if (detail>0.) {
      float viewSide = dot(n,eye), sunSide = dot(n,sunDir);
      incidence = mix(.5,abs(sunSide),detail);
      rim = mix(.5,1.-abs(viewSide),detail);
      through = max(0.,-viewSide*sunSide)*detail;
    }
    float thin = (.34+.66*open)*(.44+.56*incidence);
    float pigment = smoothstep(.0,.042,max(albedo.r,albedo.g)-albedo.b);
    float back2 = back*back;
    float scatter = (.022+back2*(.203+open*(.121*back2+.132*through)))*thin*(.73+.27*rim)*pigment;
    vec3 diffuseSky = sky*(.012+.128*open)*(.65+.35*rim);
    return albedo*(sun*scatter*vec3(1.25,1.,.46) + diffuseSky*vec3(1.17,1.07,.72));
  }
`
