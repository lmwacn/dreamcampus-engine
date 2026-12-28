// 粒径、起伏及磨圆半径按米，polish 为接触带内粗糙度的最大减量。金属件默认保留非金属漆膜。
export const finishPresets = Object.freeze({
  concrete: Object.freeze({ roughness: .81, metalness: 0, grain: .009, height: .00062, bevel: .004, contrast: .24, polish: .107 }),
  tile: Object.freeze({ roughness: .39, metalness: 0, grain: .011, height: .00015, bevel: .005, contrast: .14, polish: .146 }),
  paving: Object.freeze({ roughness: .76, metalness: 0, grain: .014, height: .00081, bevel: .006, contrast: .34, polish: .19 }),
  track: Object.freeze({ roughness: .88, metalness: 0, grain: .008, height: .0007, bevel: .003, contrast: .36, polish: .098 }),
  metal: Object.freeze({ roughness: .42, metalness: .065, grain: .005, height: .00009, bevel: .002, contrast: .17, polish: .115 }),
  wood: Object.freeze({ roughness: .53, metalness: 0, grain: .007, height: .00023, bevel: .004, contrast: .22, polish: .094 }),
})

// 各校用原有扫描纹理减去中灰作为 grain，不额外采样。通行、手扶、泥灰覆盖范围
// 由模型指定。返回底色倍率和粗糙度增量，允许 Phong 或自定义反射使用同一处磨损。
export function finishShader(kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(finishPresets, kind))
    throw new RangeError('未知的表面材质 ' + String(kind))
  const p = finishPresets[kind]
  return /* glsl */ `
    float campusGrainVisibility(float pixelMetres) {
      return 1. - smoothstep(.21, .72, pixelMetres / ${p.grain});
    }
    vec2 campusFinishAt(float pixelMetres, float grain, float useMask, float dirtMask) {
      float dust = clamp(dirtMask, 0., 1.);
      float micro = clamp(grain, -.5, .5) * campusGrainVisibility(pixelMetres);
      // 先磨平凸出的骨料，低于表面的孔隙和覆灰处保留粗糙度。
      float worn = clamp(useMask, 0., 1.) * (1. - dust) * (1. + .82 * min(micro, 0.));
      float relief = micro * ${p.contrast} * (1. - .58 * worn);
      return vec2(1. + .046 * worn - .16 * dust + relief,
                  .21 * dust - ${p.polish} * worn - .38 * relief);
    }
    vec2 campusFinish(vec2 metres, float grain, float useMask, float dirtMask) {
      vec2 span = fwidth(metres);
      return campusFinishAt(max(span.x, span.y), grain, useMask, dirtMask);
    }
    // 单像素内近似线性变化的斜率，方差为两轴变化量的平方和除以 12。
    // 输入已有的切线法线或实测纹理，避免重复计入 Three 已处理的几何法线。
    float campusSlopeVariance(vec2 slope) {
      vec2 dx = dFdx(slope), dy = dFdy(slope);
      return min(.0225, (dot(dx, dx) + dot(dy, dy)) / 12.);
    }
    // GGX 的 alpha = roughness²，微斜率方差加在 alpha² 上。
    float campusFilteredRoughness(float roughness, float variance) {
      float alpha = roughness * roughness;
      return sqrt(sqrt(min(1., alpha * alpha + variance)));
    }
    // Blinn-Phong 的角宽平方近似为 2/(n+2)。沿用原始指数，只改变局部光斑宽度。
    float campusPhongExponent(float exponent, float delta, float variance) {
      float ratio = clamp(1. + delta / ${p.roughness}, .8, 1.25);
      float alpha = ratio * ratio;
      float width = 2. * alpha * alpha / (exponent + 2.) + variance;
      return clamp(2. / width - 2., .35 * exponent, 2.4 * exponent);
    }
  `
}

// 单位盒的两个面内坐标分别到四条边的距离，先插值再取最近值。
// 只为明确指定的桌板、窗台等生成，避免把跨越整个房间的拼接边磨亮。
const edgeVarying = 'varying vec4 campusEdges;\n'
const boxVertex = /* glsl */ `
  #include <begin_vertex>
  mat4 campusModel = modelMatrix;
  #ifdef USE_INSTANCING
    campusModel *= instanceMatrix;
  #endif
  vec3 campusSize = vec3(length(campusModel[0].xyz), length(campusModel[1].xyz), length(campusModel[2].xyz));
  vec3 campusLocal = (position + .5) * campusSize;
  vec3 campusOpposite = campusSize - campusLocal;
  campusEdges = abs(normal.y) > .5 ? vec4(campusLocal.xz, campusOpposite.xz) :
                abs(normal.z) > .5 ? vec4(campusLocal.xy, campusOpposite.xy) :
                                      vec4(campusLocal.zy, campusOpposite.zy);
`
const onBox = radius => /* glsl */ `
  vec2 campusUV = campusEdges.xy;
  vec2 edgeDist = min(campusEdges.xy, campusEdges.zw);
  float nearest = min(edgeDist.x, edgeDist.y);
  vec2 du = dFdx(campusUV), dv = dFdy(campusUV);
  vec2 span = abs(du) + abs(dv);
  float campusPixel = max(span.x, span.y);
  float campusTouch = (1. - smoothstep(.002, .014, nearest))
                     * (1. - smoothstep(.005, .018, campusPixel));
  float curve = (1. - smoothstep(0., ${radius}, nearest))
              * (1. - smoothstep(.45, 1.2, campusPixel / ${radius}));
  vec2 campusBevel = vec2(dFdx(nearest), dFdy(nearest)) * (.76 * curve);
  campusHeight = campusBevel;
`
// 同一处高差产生的屏幕梯度还原到视空间。远处跳过归一化，受光法线不影响投影、深度和轮廓。
const finishNormal = /* glsl */ `
  #include <normal_fragment_maps>
  {
    vec3 dx = dFdx(vViewPosition), dy = dFdy(vViewPosition);
    if (any(notEqual(campusHeight, vec2(0.)))) {
      vec3 edge = cross(campusHeight.x * dy - campusHeight.y * dx, normal);
      float area = abs(dot(cross(dx, dy), nonPerturbedNormal));
      float scale = 1. / max(max(area, 1.e-12), 1.24 * length(edge));
      normal = normalize(normal + edge * (scale * faceDirection));
    }
  }
`
const projection = /* glsl */ `
  vec2 campusPlane(vec3 p, vec3 face) {
    return face.y > max(face.x, face.z) ? p.xz : face.x > face.z ? p.zy : p.xy;
  }
`
const onSite = /* glsl */ `
  vec3 campusPos = cameraPosition - vViewPosition * mat3(viewMatrix);
  vec3 dx = dFdx(campusPos), dy = dFdy(campusPos);
  vec3 span = abs(dx) + abs(dy);
  float campusPixel = max(max(span.x, span.z), span.y);
  vec3 campusFace = abs(cross(dx, dy));
  vec2 campusUV = campusPlane(campusPos, campusFace);
  vec2 du = campusPlane(dx, campusFace), dv = campusPlane(dy, campusFace);
  float campusTouch = 0.;
`

const bound = new WeakSet()
function inject(source, chunk, replacement) {
  const anchor = '#include <' + chunk + '>'
  if (!source.includes(anchor)) throw new Error('表面材质缺少着色器片段 ' + chunk)
  return source.replace(anchor, replacement)
}

// 为没有专用贴图的静态表面提供毫米级颗粒。只改变原材质，不创建纹理或绘制批次。
// boxEdges 限定在中心位于原点的单位盒上，盒子尺寸来自模型或实例矩阵。
export function bindFinish(material, kind, { boxEdges = false } = {}) {
  const functions = finishShader(kind)
  if (typeof boxEdges !== 'boolean') throw new TypeError('boxEdges 需要布尔值')
  if (!material?.isMeshLambertMaterial && !material?.isMeshPhongMaterial && !material?.isMeshStandardMaterial)
    throw new TypeError('表面材质需要 Lambert、Phong 或 Standard')
  if (bound.has(material)) throw new Error('同一材质不能重复绑定表面处理')
  bound.add(material)
  const p = finishPresets[kind]
  if (material.isMeshStandardMaterial) {
    material.roughness = p.roughness
    material.metalness = p.metalness
  }
  const compile = material.onBeforeCompile
  const key = material.customProgramCacheKey() + '/finish/' + kind + '/' + boxEdges
  material.customProgramCacheKey = () => key
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer)
    if (boxEdges)
      shader.vertexShader = edgeVarying + inject(shader.vertexShader, 'begin_vertex', boxVertex)
    shader.fragmentShader = (boxEdges ? edgeVarying : projection) + functions +
      inject(shader.fragmentShader, 'color_fragment', /* glsl */ `
        #include <color_fragment>
        vec2 campusFinishValue;
        vec2 campusHeight = vec2(0.);
        {
          ${boxEdges ? onBox(p.bevel) : onSite}
          float speck = 0.;
          if (campusPixel < .72 * ${p.grain}) {
            vec2 cell = campusUV / ${p.grain};
            ${kind === 'wood' ? 'cell.x *= .061; cell.y += .076 * cell.x;' : ''}
            vec3 seed = fract(floor(cell).xyx * vec3(.1031, .1030, .0973));
            seed += dot(seed, seed.yzx + 33.33);
            // 偏移每粒的中心。高差在边界前回零，解析梯度和底色共用同一粒，不另采样法线。
            vec2 centre = fract(cell) - .5 + .19 * (fract(seed.xy) - .5);
            float cap = max(0., 1. - 6.25 * dot(centre, centre));
            float signal = fract((seed.x + seed.y) * seed.z) - .5;
            speck = signal * cap * cap;
            #if !defined(USE_NORMALMAP) && !defined(USE_BUMPMAP)
              vec2 slope = (-25. * ${p.height} / ${p.grain}) * signal * cap * centre;
              ${kind === 'wood' ? 'slope.x = .061 * (slope.x + .076 * slope.y);' : ''}
              slope *= campusGrainVisibility(campusPixel) * (1. - .58 * campusTouch);
              campusHeight += vec2(dot(slope, du), dot(slope, dv));
            #endif
          }
          campusFinishValue = campusFinishAt(campusPixel, speck, campusTouch, 0.);
          diffuseColor.rgb *= campusFinishValue.x;
        }
      `)
    shader.fragmentShader = inject(shader.fragmentShader, 'normal_fragment_maps', finishNormal)
    if (material.isMeshStandardMaterial) {
      shader.fragmentShader = inject(shader.fragmentShader, 'roughnessmap_fragment',
        '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + campusFinishValue.y, .08, 1.);')
      shader.fragmentShader = inject(shader.fragmentShader, 'clearcoat_normal_fragment_begin', `
        #ifdef USE_NORMALMAP_TANGENTSPACE
          roughnessFactor = campusFilteredRoughness(roughnessFactor, campusSlopeVariance(mapN.xy));
        #endif
        #include <clearcoat_normal_fragment_begin>
      `)
    }
    if (material.isMeshPhongMaterial)
      shader.fragmentShader = inject(shader.fragmentShader, 'lights_phong_fragment', `
        #include <lights_phong_fragment>
        float campusVariance = 0.;
        #ifdef USE_NORMALMAP_TANGENTSPACE
          campusVariance = campusSlopeVariance(mapN.xy);
        #endif
        material.specularShininess = campusPhongExponent(shininess, campusFinishValue.y, campusVariance);
      `)
  }
  material.needsUpdate = true
  return material
}

// 两张等大的灰度扫描图共用一个采样器，分别读红、绿通道。
// 不缩放、不丢失原图精度，给反射深度留出一个 WebGL 纹理单元。
export function packSurfaceChannels(T, red, green) {
  const { width, height } = red
  if (!width || !height || green.width !== width || green.height !== height)
    throw new RangeError('表面通道需要两张等大的非空图像')
  const image = document.createElement('canvas')
  image.width = width
  image.height = height
  const ctx = image.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('无法读取表面纹理')
  // DataTexture 按底行优先上传，与 ImageLoader 贴图默认的纵向翻转一致。
  ctx.setTransform(1, 0, 0, -1, 0, height)
  const packed = new Uint8Array(width * height * 2)
  for (const [channel, source] of [red, green].entries()) {
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(source, 0, 0)
    const data = ctx.getImageData(0, 0, width, height).data
    for (let i = 0; i < data.length; i += 4) packed[i / 2 + channel] = data[i]
  }
  const tex = new T.DataTexture(packed, width, height, T.RGFormat)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.generateMipmaps = true
  tex.needsUpdate = true
  return tex
}
