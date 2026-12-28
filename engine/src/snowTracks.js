import { createFootsteps } from './footsteps.js'

// 鞋底以米为单位在已有薄雪覆盖率里压痕。整校共用一组小型 uniform，
// 不生成贴花，不改路面高度，不额外占用材质纹理单元。
const limit = 18
const lifetime = 38
const clamp = (x) => Math.max(0, Math.min(1, x))
const compression = `
  uniform vec4 campusSteps[${limit}];
  uniform vec4 campusTrackBounds;
  uniform int campusStepCount;
  float campusPressedSnow(vec2 p, float snow) {
    if (campusStepCount==0) return snow;
    vec2 aa=fwidth(p);
    if(snow<.001 || any(lessThan(p,campusTrackBounds.xy)) || any(greaterThan(p,campusTrackBounds.zw))) return snow;
    float packedSnow=0.;
    float softness=clamp(.32+max(aa.x,aa.y)*13.,.32,1.2);
    for(int i=0;i<${limit};i++){
      if(i>=campusStepCount)break;
      vec4 mark=campusSteps[i];
      vec2 v=p-mark.xy;
      if(dot(v,v)>.031)continue;
      vec2 facing=vec2(sin(mark.z),-cos(mark.z));
      vec2 q=vec2(dot(v,vec2(-facing.y,facing.x))*sign(mark.w),dot(v,facing));
      // 前掌偏向大脚趾，后跟较窄，内侧足弓保留白雪。
      float toe=length((q-vec2(-.003,.055))*vec2(18.,11.5));
      float heel=length((q-vec2(.004,-.076))*vec2(23.2,16.9));
      float side=length((q-vec2(.026,-.019))*vec2(48.,14.));
      float d=min(min(toe,heel),side);
      float edge=1.-smoothstep(1.-softness,1.+softness*.24,d);
      float grooves=.88+.12*cos((q.y+.49*abs(q.x))*299.)*(1.-smoothstep(.002,.016,max(aa.x,aa.y)));
      packedSnow=max(packedSnow,edge*abs(mark.w)*grooves);
    }
    // 新雪在鞋底处被踩开，深雪仍留下压实的浅色层。
    return snow*(1.-packedSnow*(.97-.26*snow));
  }
`

export function createSnowTracks(T) {
  const steps = Array.from({ length: limit }, () => new T.Vector4())
  const region = new T.Vector4()
  const active = { value: 0 }
  const prints = []
  let elapsed = 0,
    pressure = 0,
    area
  const stepsTaken = createFootsteps((x, z, yaw, side) => {
    if (prints.length === limit) prints.shift()
    prints.push({ x, z, yaw, weight: side * pressure, at: elapsed })
  })

  function bind(shader) {
    if (shader.uniforms.campusSteps) throw new Error('积雪脚印重复绑定')
    shader.uniforms.campusSteps = { value: steps }
    shader.uniforms.campusStepCount = active
    shader.uniforms.campusTrackBounds = { value: region }
    shader.fragmentShader = compression + shader.fragmentShader
  }
  function clear() {
    stepsTaken.reset()
    prints.length = active.value = elapsed = 0
  }
  function update(player, dt, amount, site = 0) {
    if (!Number.isFinite(dt) || dt < 0 || !Number.isFinite(amount) || amount < 0 || amount > 1)
      throw new RangeError('雪地脚印需要有效的秒数与积雪量')
    if (site !== area || amount <= 0.03) {
      clear()
      area = site
      if (amount <= 0.03) return
    }
    elapsed += dt
    while (prints.length && elapsed - prints[0].at >= lifetime) prints.shift()
    pressure = clamp(amount * 2.6)
    stepsTaken.update(player, dt)
    active.value = prints.length
    if (!prints.length) return
    let minX = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxZ = -Infinity
    for (let i = 0; i < prints.length; i++) {
      const { x, z, yaw, weight, at } = prints[i]
      // 先保留完整的鞋底轮廓，持续降雪再从早期脚印开始填平。
      const age = clamp(((elapsed - at) / lifetime - 0.16) / 0.84)
      steps[i].set(x, z, yaw, weight * (1 - age * age * (3 - 2 * age)))
      minX = Math.min(minX, x)
      minZ = Math.min(minZ, z)
      maxX = Math.max(maxX, x)
      maxZ = Math.max(maxZ, z)
    }
    region.set(minX - 0.18, minZ - 0.18, maxX + 0.18, maxZ + 0.18)
  }
  return { bind, update, clear }
}
