import { applyLight, gatherLight } from './photometry.js'
import { depthDistance } from './depth.js'

// 将当地日照转到主眼坐标系。校区或室内场景有自己的朝北方向时，先绕世界 Y 轴旋转。
export function createContactSun(T) {
  const north = new T.Vector3(0, 1, 0), ray = new T.Vector3()
  const value = new T.Vector4(0, 0, 0, 0)
  function update(camera, clock, cloud, rotation = 0) {
    ray.fromArray(clock.direction)
    const light = T.MathUtils.smoothstep(ray.y, .015, .26) * clock.beam * (1 - cloud) ** 2
    if (rotation) ray.applyAxisAngle(north, rotation)
    ray.transformDirection(camera.matrixWorldInverse)
    value.set(ray.x, ray.y, ray.z, light)
  }
  return { value, update }
}

// 薄窗框、扶手和叶缘的两侧都可能是背景。在同一平面，透视深度的倒数沿屏幕
// 线性变化。因此只在斜率很大且两侧不共面时才回到像素所在深度，不压平斜看地面。
export const surfaceNormal = /* glsl */ `
  vec3 campusTangent(vec2 uv,vec3 p,vec2 delta,vec2 plane){
    vec3 a=pointAt(uv+delta)-p,b=p-pointAt(uv-delta);
    vec3 edge=abs(a.z)<abs(b.z)?a:b;
    float width=max(1.e-7,max(plane.x,plane.y));
    if(abs(edge.z)<=1.36*width)return edge;
    // 约去两个倒数深度差的公分母，避免远景除法放大误差。
    float forward=a.z*(-p.z+b.z);
    float backward=b.z*(-p.z-a.z);
    float bend=abs(forward-backward)/max(abs(forward)+abs(backward),1.e-8);
    float clipped=smoothstep(1.36,4.5,abs(edge.z)/width)*smoothstep(.32,.88,bend);
    return mix(edge,vec3(plane,0.),clipped);
  }
  vec3 campusNormal(vec2 uv,vec3 p,vec2 pixel,vec2 slope){
    vec2 plane=-2.*p.z*slope*pixel;
    vec3 tx=campusTangent(uv,p,vec2(pixel.x,0.),vec2(plane.x,0.));
    vec3 ty=campusTangent(uv,p,vec2(0.,pixel.y),vec2(0.,plane.y));
    vec3 n=cross(tx,ty);
    return n*inversesqrt(max(dot(n,n),1.e-21));
  }
`

// 由场景提供 pointAt(uv)，以兼容门洞后的第二套深度坐标。遮蔽、接触和反弹
// 共用同一圈螺旋采样与法线；距离、采样跨度和最终的照度混合仍由场地标定。
export function screenLight(taps, { contact = false, soft = false, snap = false } = {}) {
  if (!Number.isInteger(taps) || taps < 4 || taps > 32 || taps % 2) throw new RangeError('采样数须为 4 到 32 之间的偶数')
  // 只在采样方向足够密时分辨太阳一侧的局部遮挡。较低档位无方向计算开销。
  const directional = taps >= 16
  return /* glsl */ `
    ${directional ? 'uniform vec4 campusSunView;' : ''}
    ${gatherLight}
    ${surfaceNormal}
    vec2 campusShade(sampler2D sourceMap, vec2 uv, vec3 p, vec3 n, vec2 pixel,
                     float metre, float radius, vec2 extent, float angle, float bias, float floorCosine) {
      vec2 axis=vec2(cos(angle),sin(angle)), sum=vec2(0.);
      vec4 flux=vec4(0.);
      ${directional ? `
        float direct=campusSunView.w*smoothstep(.03,.53,dot(n,campusSunView.xyz))
                    *(1.-smoothstep(8.,24.,-p.z));
      ` : ''}
      const int count=${taps};
      for(int i=0;i<count;i++){
        float t=(float(i)+${snap ? '.55' : soft ? '.5' : '.75'})/float(count);
        // 螺旋每步只旋转单位向量。保留标量半径，后面无需再从两个分量求长度。
        float stepSize=extent.x+extent.y*t*t;
        vec2 offset=axis*stepSize;
        vec2 q=uv+pixel*${snap ? 'round(offset)' : 'offset'};
        vec3 ray=pointAt(q)-p;
        float d2=max(1.e-8,dot(ray,ray));
        float cosine=dot(n,ray), invD=inversesqrt(d2);
        // 像素间很近、沿视线却相隔很远的物体，多半是挡在眼前的另一层。
        // 近处留出接触带。用实际采样跨度衰减跨层暗边和亮窗漏色。
        float span2=stepSize*stepSize*metre*metre+.00016;
        float jump=ray.z*ray.z;
        float sameLayer=1.-.9*smoothstep(12.*span2,56.*span2,jump);
        vec2 border=min(q,1.-q);
        float valid=sameLayer*clamp(79.*min(border.x,border.y),0.,1.);
        float weight=valid*max(0.,(cosine-bias)*invD-floorCosine);
        ${directional ? `
          // 沿用同一圈深度样本。只在朝阳面增强遮住太阳方向的近邻，
          // 避免桌腿两边形成同样浓的暗圈。较远的阴影仍由太阳投影决定。
          float towards=smoothstep(.51,.97,dot(ray,campusSunView.xyz)*invD);
          weight*=1.+direct*(towards*.97-.105)*max(0.,1.-d2/.175);
        ` : ''}
        sum.x+=weight*${soft ? '(1.-smoothstep(.04*radius,radius,sqrt(d2)))' : 'max(0.,1.-d2/(radius*radius))'};
        ${contact ? 'sum.y+=weight*max(0.,1.-d2/(.058*radius*radius));' : ''}
        if(-p.z<27. && d2<2.65 && valid>0.)
          gatherSurface(flux,sourceMap,q,cosine,invD,d2,valid,metre,i%2==0?2.:0.);
        axis=mat2(-.737369,.675490,-.675490,-.737369)*axis;
      }
      storeSurface(flux,-p.z,float(count));
      return sum/float(count);
    }
  `
}

// 不需要门洞二次投影的场景可以共用深度编码和上采样。两个 RGBA8 附件中，
// 第一张存大范围遮蔽、两通道对数深度和接触影，第二张存反弹光和近场遮挡。
export function surfaceLighting(taps, { far = 110, radius = 2.6, spread = .075, extent = 82, wide = false } = {}) {
  if (![far, radius, spread, extent].every(n => Number.isFinite(n) && n > 0) ||
      far > 256 || extent < 6 || typeof wide !== 'boolean')
    throw new RangeError('无效的遮蔽距离、半径或采样范围')
  const depth = /* glsl */ `
    ${depthDistance}
    varying vec2 st;
    uniform highp sampler2D depths;
    uniform sampler2D source;
    uniform vec2 clip, pixel, slope;
    float distanceAt(vec2 uv){
      return campusDistance(texture2D(depths,uv).r,clip);
    }
  `
  const gather = depth + /* glsl */ `
    vec3 pointAt(vec2 uv){
      return vec3((uv*2.-1.)*slope,-1.)*distanceAt(uv);
    }
    ${screenLight(taps,{contact:true,snap:true})}
    void main(){
      vec2 uv=(floor(st/pixel)+.5)*pixel;
      vec3 p=pointAt(uv);
      float z=-p.z;
      localLight=vec4(0.);
      if(z>=float(${far})){gl_FragColor=vec4(0.);return;}
      vec3 n=campusNormal(uv,p,pixel,slope);
      float metre=z*pixel.y*2.*slope.y;
      float r=min(float(${radius}),.32+float(${spread})*z);
      float reach=clamp(r/metre,6.,float(${extent}));
      float angle=sampleAngle+6.283185*fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.005837))));
      vec2 occ=campusShade(source,uv,p,n,pixel,metre,r,vec2(1.,reach),angle,metre*.16,.045);
      float encoded=clamp((log2(z)+4.)/12.,0.,1.)*255.;
      gl_FragColor=vec4(occ.x,floor(encoded)/255.,fract(encoded),occ.y);
    }
  `
  // 流畅档只读周围四个纹素。九点滤波给邻面更多权重，同时收窄允许的深度差，
  // 避免窗框和黑板轮廓渗入远处。两种路径共用原始的反弹能量。
  const resolve = depth + applyLight + /* glsl */ `
    uniform sampler2D shade;
    uniform vec2 size;
    vec2 campusResolveLight(float z, out vec4 lightField){
      float center=(log2(z)+4.)/12.;
      vec2 grid=st*size-.5;
      vec2 base=floor(${wide ? 'grid+.5' : 'grid'});
      vec2 occ=vec2(0.);
      lightField=vec4(0.);
      float total=${wide ? '.055' : '.03'};
      const int start=${wide ? -1 : 0};
      for(int y=start;y<=1;y++)for(int x=start;x<=1;x++){
        vec2 q=base+vec2(float(x),float(y));
        vec2 uv=(q+.5)/size;
        vec4 a=texture2D(shade,uv);
        float dz=center-dot(a.gb,vec2(1.,1./255.));
        ${wide ? `
          vec2 off=q-grid;
          float weight=max(0.,1.-dot(off,off)*.32)/(1.+dz*dz*115000.);
        ` : `
          vec2 d=1.-abs(q-grid);
          float weight=d.x*d.y/(1.+dz*dz*64000.);
        `}
        total+=weight;
        occ+=weight*a.ra;
        if(z<27.)lightField+=weight*texture2D(localLightMap,uv);
      }
      lightField/=total;
      return occ/total;
    }
  `
  return { gather, resolve }
}

// 共用线性光肩部。彩色灯或涂料可按峰值做等比例压缩，浅色窗景用通道曲线。
// 接近白色时柔和减小饱和度，避免彩色过曝区突变为灰色。
export const toneCurve = /* glsl */ `
  // 高于窗景参考白的部分按亮度收回，保留天空、白墙和树叶原来的通道比例。
  vec3 campusWindowRange(vec3 light, float knee, float strength) {
    float bright=dot(light,vec3(.2126,.7152,.0722));
    float excess=max(bright-knee,0.);
    float shoulder=excess*inversesqrt(1.+strength*excess);
    return light*(1.-(excess-shoulder)/max(knee,bright));
  }
  // 受光面由偏暖日照主导，背阴处的漫反射更多来自天空。夜间和阴雨不追加这种色差。
  vec3 campusDayFill(vec3 light, float strength) {
    float y=dot(light,vec3(.2126,.7152,.0722));
    float sun=smoothstep(.079,.47,y);
    float surface=smoothstep(.003,.061,y)*(1.-smoothstep(.5,.96,y));
    vec3 balance=mix(vec3(.914,.966,1.037),vec3(1.057,1.025,.983),sun);
    return light*mix(vec3(1.),balance,strength*surface);
  }
  vec3 campusShoulder(vec3 color, float start, float width) {
    vec3 c=max(color,vec3(0.));
    vec3 excess=max(c-start,vec3(0.));
    return min(c,vec3(start))+width*excess/(excess+width);
  }
  vec3 campusPeak(vec3 c, float start, float fade) {
    float high=max(c.r,max(c.g,c.b));
    if(high<=start)return c;
    float head=1.-start;
    float top=1.-head*head/(high+head-start);
    return mix(c*(top/high),vec3(top),1.-1./(1.+fade*(high-top)));
  }
  vec3 campusWindowTone(vec3 c, float windowLight) {
    vec3 normal=min(c,vec3(.59))+.46*(1.-exp(-max(vec3(0.),c-.59)/.46));
    return mix(normal,campusShoulder(c,.39,.616),windowLight);
  }
`
