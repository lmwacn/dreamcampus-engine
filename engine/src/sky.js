import { createDayClock } from './timing.js'
import { cloudBase, createCloudShade } from './cloudShade.js'

// 使用校区当地太阳时。南半球的夏季取负赤纬，纬度和模型北向由各校提供。
const rad = Math.PI / 180
const declinations = { spring: 9, summer: 21, autumn: -7, winter: -21 }
function smooth(a, b, x) {
  const u = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}

// 两片云场沿同一风向交接。取样方向投到云底再平移，低空的远云慢、头顶的近云快。
// 每 64 秒换入另一片云场，进出时权重斜率都为零，避免无限拉伸全景图的天顶。
const span = 1.45
function flowAt(wind, out) {
  const phase = wind / 64
  const bank = Math.floor(phase)
  const t = phase - bank
  out[0] = t * span
  out[1] = (bank * 0.381966) % 1
  out[2] = ((bank + 1) * 0.381966) % 1
  out[3] = smooth(0, 1, t)
}

// 只在天空图载入时缩小一次。CPU 读同一片天空的透光率，不读回 WebGL 帧缓冲。
function cloudField(image) {
  if (!image?.width || !image.height) throw new RangeError('天空贴图尚未加载')
  if (!image.data) {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 256
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    image = ctx.getImageData(0, 0, canvas.width, canvas.height)
  }
  const { data, width, height } = image
  if (data.length !== 4 * width * height) throw new RangeError('天空贴图应为四通道像素')
  function value(i, high) {
    return high ? data[i] / 255 : (data[i] * 0.84 + data[i + 1] * 0.29 - data[i + 2] * 0.22) / 255
  }
  // 水平方向循环，竖向和 Three.js 的 flipY 保持一致。
  function read(u, v, high) {
    const x = (u - Math.floor(u)) * width - 0.5
    const y = Math.min(height - 1, Math.max(0, (1 - v) * height - 0.5))
    const a = Math.floor(x),
      b = Math.floor(y)
    const i = 4 * (((a + width) % width) + width * b),
      j = 4 * (((a + 1) % width) + width * b)
    const s = b + 1 < height ? 4 * width : 0
    const upper = value(i, high) * (1 - x + a) + value(j, high) * (x - a)
    const lower = value(i + s, high) * (1 - x + a) + value(j + s, high) * (x - a)
    return upper * (1 - y + b) + lower * (y - b)
  }
  function bank(x, y, z, distance, offset) {
    const shift = distance * (0.09 + 0.91 * y)
    const dx = x - 0.92 * shift
    const dz = z + 0.39 * shift
    const u = Math.atan2(dx, -dz) / (2 * Math.PI) + 0.47 + offset
    const h = 0.528 + (0.465 * Math.atan2(y, Math.hypot(dx, dz))) / (0.5 * Math.PI)
    const r = 0.004
    // 取日轮或月轮及其周围一小圈，避免云边一两个像素造成直射光闪烁。
    return (
      (read(u, h, false) * 4 +
        read(u - r, h, false) +
        read(u + r, h, false) +
        read(u, h - r, false) +
        read(u, h + r, false)) /
      8
    )
  }
  return ([x, y, z], wind, flow) => {
    const sign = y < 0 ? -1 : 1
    const arc = Math.atan2(sign * x, -sign * z) / (2 * Math.PI)
    const v = Math.asin(Math.min(1, Math.abs(y))) / (0.5 * Math.PI)
    const a = bank(sign * x, Math.abs(y), sign * z, flow[0], flow[1])
    const b = bank(sign * x, Math.abs(y), sign * z, flow[0] - span, flow[2])
    const t = flow[3]
    const low = 0.5 + (a + (b - a) * t - 0.5) * (1 + t * (1 - t))
    const high = read(arc + 0.792 + wind * 0.00054, 0.54 + 0.45 * v ** 1.13, true)
    const layer = smooth(0.12, 0.88, low)
    return layer + smooth(0.46, 0.94, high) * 0.23 * (1 - layer)
  }
}

export function createSkyClock({ hour = 12, east = 1, latitude = 36, north = 0 } = {}) {
  if (![1, -1].includes(east) || !Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(north))
    throw new RangeError('无效的日照方位')
  const lat = latitude * rad
  const time = createDayClock(hour)
  // 北向从 -Z 开始向 +X 顺时针量取，east 仅用于东西镜像的模型。
  const bearing = (north % 360) * rad
  const cos = Math.cos(bearing), sin = Math.sin(bearing)
  const tilt = (season) => (latitude < 0 ? -1 : 1) * declinations[season]
  let angle = tilt('summer'),
    seasonKey,
    shift
  const direction = [0, 0, 0]
  let map, shade,
    cloudiness = 0,
    beam = 1
  const uniforms = {
    campusWind: { value: 0 },
    campusFlow: { value: new Float32Array(4) },
    campusDay: { value: 0 },
    campusCityLight: { value: 0 },
    campusSidereal: { value: 0 },
    campusStorm: { value: 0 },
    campusRainCloud: { value: 0 },
    campusRainTime: { value: 0 },
  }
  function coverAt(ray) {
    return smooth(0.12, 0.93, map(ray, uniforms.campusWind.value, uniforms.campusFlow.value))
  }
  function position() {
    flowAt(uniforms.campusWind.value, uniforms.campusFlow.value)
    const hourAngle = (time.hour - 12) * 15 * rad,
      dec = angle * rad
    const meridian = Math.cos(dec) * Math.cos(hourAngle)
    const x = -east * Math.cos(dec) * Math.sin(hourAngle)
    direction[1] = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * meridian
    const z = Math.sin(lat) * meridian - Math.cos(lat) * Math.sin(dec)
    direction[0] = cos * x - sin * z
    direction[2] = sin * x + cos * z
    uniforms.campusDay.value = smooth(-0.17, 0.148, direction[1])
    // 城市散射光在入夜后较强，午夜以后只保留道路与值班灯，跨日时保持连续。
    const late = time.hour < 12 ? time.hour + 24 : time.hour
    uniforms.campusCityLight.value = 1 - 0.67 * smooth(21, 25.8, late) * (1 - smooth(28.8, 31, late))
    uniforms.campusSidereal.value = hourAngle
    // 阴雨天宿主已压低直射光。只在晴空下叠加云团投下的阴影。
    const strength = map ? 0.52 * (1 - cloudiness) : 0
    const cover = strength ? coverAt(direction) : 0
    beam = 1 - strength * cover
    shade?.update(direction, cover, beam, strength * smooth(0.06, 0.32, direction[1]), coverAt)
  }
  position()
  return {
    direction,
    uniforms,
    setCloudMap(image) {
      map = cloudField(image)
      position()
    },
    bindCloudShade(T, scene) {
      shade ??= createCloudShade(T)
      const release = shade.bind(scene)
      position()
      return () => {
        if (release()) shade = undefined
      }
    },
    get beam() {
      return beam
    },
    get occupancy() {
      // 教学楼熄灯时段跨过午夜，凌晨保留值班照明。
      const h = time.hour < 12 ? time.hour + 24 : time.hour
      return 1 - 0.92 * smooth(22, 24.4, h) * (1 - smooth(28.5, 30.25, h))
    },
    get azimuth() {
      return Math.atan2(direction[0], -direction[2])
    },
    get elevation() {
      return Math.asin(Math.max(-1, Math.min(1, direction[1])))
    },
    get daylight() {
      return uniforms.campusDay.value
    },
    get blueHour() {
      return smooth(-0.26, -0.108, direction[1]) * (1 - smooth(-0.072, 0.062, direction[1]))
    },
    get phase() {
      const y = direction[1]
      const h = time.hour
      if (y < -0.23) return h < 12 ? '凌晨' : h >= 22.5 ? '深夜' : '夜晚'
      if (h < 12 && y < 0) return '拂晓'
      if (h >= 12 && y < -0.075) return '入夜'
      if (h >= 12 && y < 0.235) return '黄昏'
      return h < 9 ? '清晨' : h < 11.5 ? '上午' : h < 13 ? '正午' : '午后'
    },
    get warm() {
      return (1 - smooth(0.03, 0.38, direction[1])) * smooth(-0.21, -0.015, direction[1])
    },
    get hour() {
      return time.hour
    },
    get text() {
      return time.text
    },
    get moving() {
      return time.moving || !!shift
    },
    get playing() {
      return time.playing
    },
    set playing(value) {
      time.playing = value
    },
    frame: time.frame,
    suspend: time.suspend,
    set(value) {
      time.set(value)
      position()
    },
    seek(value) {
      time.seek(value, lat, angle * rad)
    },
    finish() {
      time.finish()
      if (shift) angle = tilt(seasonKey)
      shift = null
      position()
    },
    // 同一浏览器帧可能为镜面、室内、留影分别绘制。这里只推进天气，不能重复给时钟计时。
    update(dt, season, cloud, rain = 0) {
      if (
        !Number.isFinite(dt) ||
        dt < 0 ||
        !Number.isFinite(cloud) ||
        cloud < 0 ||
        cloud > 1 ||
        !Number.isFinite(rain) ||
        rain < 0 ||
        rain > 1 ||
        !Object.hasOwn(declinations, season)
      )
        throw new RangeError('无效的天空时间或气候')
      if (season !== seasonKey) {
        shift = seasonKey && dt > 0 ? { from: angle, t: 0 } : null
        seasonKey = season
        if (!shift) angle = tilt(season)
      }
      if (shift) {
        shift.t += dt
        angle = shift.from + (tilt(season) - shift.from) * smooth(0, 8, shift.t)
        if (shift.t >= 8) shift = null
      }
      cloudiness = cloud
      uniforms.campusStorm.value = rain
      // 玻璃上的水珠按实际秒数滑动。加速昼夜不会改变重力，停止降雨后只留下静态水痕。
      uniforms.campusRainTime.value = rain > 0 ? uniforms.campusRainTime.value + dt : 0
      uniforms.campusWind.value += dt * (1 + 0.68 * cloud)
      position()
    },
  }
}

// 使用同一套天空计算天球、玻璃与水面。全景纹理只提供云形，太阳和月亮独立于风向。
// 海拔角较低时压缩云带，纹理跨经度接缝时以最短弧长选择采样等级。
export function skyShader(cloudUniform) {
  if (!['cloud', 'cloudiness', 'overcast'].includes(cloudUniform)) throw new RangeError('未知云量变量')
  return `
    uniform sampler2D sky;
    uniform vec3 horizon;
    uniform float azimuth, elevation, warm, ${cloudUniform};
    uniform float campusWind, campusDay, campusSidereal, campusStorm, campusRainCloud, campusCityLight;
    uniform vec4 campusFlow;

    vec3 campusCloudSample(sampler2D layerMap,vec2 coords) {
      vec2 dx=dFdx(coords),dy=dFdy(coords);
      dx.x-=round(dx.x);
      dy.x-=round(dy.x);
      return textureGrad(layerMap,coords,dx,dy).rgb;
    }
    vec2 campusCloudUV(vec3 d, float travel, float offset) {
      float h=max(0.,d.y);
      vec2 p=d.xz+vec2(-.92,.39)*travel*(.09+.91*h);
      float radius=length(p);
      float arc=radius>.00001?atan(p.x,-p.y)/6.2831853:0.;
      return vec2(arc+.47+offset,.528+.465*atan(h,max(.00001,radius))/1.5707963);
    }
    vec3 campusCloudBank(sampler2D layerMap,vec3 d) {
      vec3 incoming=campusCloudSample(layerMap,campusCloudUV(d,campusFlow.x-${span},campusFlow.z));
      return mix(campusCloudSample(layerMap,campusCloudUV(d,campusFlow.x,campusFlow.y)),incoming,campusFlow.w);
    }
    float campusStarHash(vec3 p) {
      vec3 q=fract(p*vec3(.1031,.11369,.13787));
      q+=dot(q,q.yzx+19.19);
      return fract((q.x+q.y)*q.z);
    }
    vec3 skyRadiance(vec3 d) {
      float clouds=${cloudUniform};
      float h=clamp(d.y,0.,1.);
      // 同一高度的云底与地面投影共用世界坐标。行走与航拍时，日月不发生近景视差。
      vec3 ray = normalize(vec3(d.xz*(${cloudBase}. - cameraPosition.y) + h*cameraPosition.xz,
                                d.y*${cloudBase}.).xzy);
      float arc=abs(ray.y)<.999999?atan(ray.x,-ray.z)/6.2831853:0.;
      float v=asin(clamp(ray.y,0.,1.))/1.5707963;
      vec3 bank=campusCloudBank(sky,ray);
      vec3 high=campusCloudSample(sky,vec2(arc+.792+campusWind*.00054,.54+.45*pow(v,1.13)));
      float density=dot(bank,vec3(.84,.29,-.22));
      float layer=smoothstep(.12,.88,.5+(density-.5)*(1.+campusFlow.w*(1.-campusFlow.w)));
      float cirrus=smoothstep(.46,.94,high.r)*.23;
      float deck=clamp(layer+cirrus*(1.-layer),0.,1.);
      float front=clamp(clouds+clouds*(1.-clouds)*(.86*(deck-.4)+.35*d.x),0.,1.);
      float cover=mix(deck,1.,front);
      vec3 solar=vec3(sin(azimuth)*cos(elevation),sin(elevation),-cos(azimuth)*cos(elevation));
      float angle=length(d-solar), lunar=length(d+solar);
      float dusk=clamp(warm,0.,1.);
      float low=pow(1.-h,3.);
      float facing=smoothstep(-.76,.98,dot(d,solar));
      // 晨光偏淡，夕照在低空留下较厚的橘红色带。背向太阳时以蓝灰色天空为主。
      float evening=smoothstep(-.32,.32,sin(campusSidereal));
      float sunlight=smoothstep(.02,.996,dot(d,solar));
      float horizonBand=low*low;
      vec3 zenith=mix(vec3(.039,.158,.44),vec3(.026,.068,.181),dusk);
      vec3 sunset=mix(vec3(.238,.274,.416),mix(vec3(1.,.478,.228),vec3(1.11,.289,.077),evening),sunlight);
      vec3 air=mix(zenith,mix(vec3(.51,.686,.91),sunset,dusk),low);
      // 低角度阳光仅照亮朝向太阳的一带，背光云底仍保持冷色。
      vec3 lit=mix(vec3(.94,.97,1.),mix(vec3(.281,.314,.435),vec3(1.,.525,.289),facing*sunlight),dusk);
      float rim=exp(-angle*4.7)*4.*deck*(1.-deck);
      vec3 cumulus=lit*(.34+.72*bank.g+.16*rim);
      vec3 day=mix(air,cumulus,deck);
      // 厚层云以柔和的天光为主，阵雨时才显露暗云底和更明显的云带。
      float stratus=.55+.12*low+.091*(bank.g-.56)+.074*(high.g-.55)+.062*facing;
      vec3 grey=vec3(.992,.995,1.04)*stratus;
      // 降雨前云底先压暗，避免蓝天先闪成发白的层云再转暗。
      vec3 storm=vec3(.298,.339,.395)*(.53+.42*high.g+.29*bank.r+.21*low);
      float rainBase=max(campusRainCloud,campusStorm);
      // 发展中的厚云先遮住照在低云上的直射光，雨云铺满天空后交给云底自身的颜色。
      day*=1.-.17*campusRainCloud*(1.-front);
      float rainBand=rainBase*(2.-rainBase);
      day=mix(day,mix(grey,storm,rainBand)*mix(vec3(1.),vec3(.88,.77,.72),dusk),front);
      vec3 sunTint=mix(vec3(1.,.888,.662),vec3(1.,.426,.127),dusk);
      float sunVisible=smoothstep(-.06,.027,elevation)*(1.-front);
      float halo=1.26*exp(-angle*28.)*(1.-deck*.91);
      day+=sunTint*sunVisible*(.36*exp(-angle*3.1)+halo);
      // 星点固定在天球上，绕天极随时刻转动，云层和晨曦会盖住它们。
      float cs=cos(campusSidereal),sn=sin(campusSidereal);
      vec2 pole=vec2(d.y*.81+d.z*.586,d.x);
      // 三维网格在单位天球上取样，避免靠近赤道时星点被拉长。
      vec3 starUV=vec3(mat2(cs,sn,-sn,cs)*pole,d.y*.586-d.z*.81)*132.;
      float seed=campusStarHash(floor(starUV));
      float pointSize=clamp(length(fwidth(starUV)),.045,.5);
      float stars=smoothstep(.944,.999,seed)*(1.-smoothstep(.02,.119+pointSize*.5,length(fract(starUV)-.5)));
      stars*=smoothstep(.12,.58,h)*(.047+.28*fract(seed*394.))*(1.-.58*campusCityLight);
      // 夜间云底反射地面的路灯。低云靠近城际天光，晴空的天顶保留更深的黑蓝色。
      vec3 night=mix(vec3(.0018,.0031,.0086),vec3(.012,.018,.034),low);
      vec3 city=vec3(.031,.022,.014)*campusCityLight;
      night+=city*horizonBand;
      vec3 cloudFloor=vec3(.012,.017,.028)+city*(.36+.55*low);
      cloudFloor*=.52+.35*high.g+.36*bank.g;
      night=mix(night,cloudFloor,cover);
      float glow=.24*exp(-lunar*37.)+.035*exp(-lunar*6.);
      night+=vec3(.77,.863,1.)*(glow+stars)*(1.-cover);
      vec3 result=mix(night,day,campusDay);
      // 太阳沉入地平线后，低空的余晖比高空消退得慢，云下表面先于云顶入阴影。
      float blueHour=smoothstep(-.26,-.108,solar.y)*(1.-smoothstep(-.072,.062,solar.y));
      float gleam=smoothstep(-.173,-.033,solar.y);
      vec3 twilight=mix(vec3(.004,.012,.051),vec3(.104,.191,.406),low);
      vec3 embers=mix(vec3(.72,.243,.129),vec3(.93,.182,.073),evening);
      float thin=4.*layer*(1.-layer);
      twilight*=1.-deck*(.46-.28*high.g);
      twilight+=embers*gleam*sunlight*(horizonBand+.28*thin*low);
      twilight+=vec3(.21,.054,.047)*(1.-sunlight)*gleam*low*(1.-low);
      result=mix(result,twilight,blueHour*(1.-.78*front));
      float haze=smoothstep(-.012,mix(.132,.247,clouds),h);
      vec3 mist=horizon+embers*(.52*blueHour*gleam+.19*dusk*campusDay)*sunlight*(1.-front);
      result=mix(mist,result,haze);
      // 雾散射与日轮分开，日轮被地平线逐行遮住，低空光晕仍可透过薄云。
      float above=smoothstep(-.001,.001,d.y);
      float disc=1.-smoothstep(.0044,.0064,angle);
      float veil=(1.-front)*(1.-smoothstep(.46,.92,deck));
      float direct=mix(.33,1.,smoothstep(-.008,.105,elevation));
      vec3 diskLight=mix(vec3(1.,.224,.045),sunTint,smoothstep(-.003,.13,elevation));
      result+=above*diskLight*(4.9*disc*veil*direct+.52*halo*sunVisible*(1.-haze));
      // 从日月连线取得月面坐标。大块灰斑固定在月面上，偏离中心时逐渐变暗。
      if(lunar<.008){
        vec3 right=normalize(vec3(-solar.z+.00001,0.,solar.x));
        vec2 p=vec2(dot(d,right),dot(d,cross(right,solar)))/.006;
        float sea=1.-smoothstep(.14,.42,length((p-vec2(-.26,.26))*vec2(.74,1.)));
        sea+=1.-smoothstep(.16,.34,length((p-vec2(.37,-.02))*vec2(1.,.73)));
        float albedo=.97-.19*dot(p,p)-.23*sea;
        float moon=(1.-smoothstep(.005,.0073,lunar))*albedo;
        result+=vec3(.87,.923,1.)*moon*above*(1.-cover)*(1.-campusDay)*(.29+.71*haze);
      }
      return result;
    }
  `
}

// 相机平移不带动天空，天球不写深度。延迟着色或后处理的宿主在最后一步转换色彩空间。
export function createSkyDome(T, uniforms, { radius = 290, farDepth = false, linear = false, shader = skyShader('cloud') } = {}) {
  if (!Number.isFinite(radius) || radius <= 0) throw new RangeError('天球半径须为正的有限数值')
  const dome = new T.Mesh(
    new T.SphereGeometry(radius, 48, 24),
    new T.ShaderMaterial({
      uniforms,
      side: T.BackSide,
      depthWrite: false,
      vertexShader: `
        varying vec3 dir;
        void main() {
          dir=position;
          gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
          ${farDepth ? 'gl_Position.z=gl_Position.w;' : ''}
        }`,
      fragmentShader: `
        ${shader}
        varying vec3 dir;
        void main() {
          gl_FragColor=vec4(skyRadiance(normalize(dir)),1.);
          ${linear ? '' : '#include <colorspace_fragment>'}
        }`,
    }),
  )
  dome.name = 'sky'
  dome.userData.ignoreFlight = true
  dome.renderOrder = -1
  dome.frustumCulled = false
  return dome
}
