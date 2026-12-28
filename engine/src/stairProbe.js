// 原点是首层楼梯口。局部 z 沿左跑上行，右跑通往上一层。
// 只上传离镜头最近的梯井。光照在真实踏面求交，转头时不移动探针。
export function stairProbe(shafts) {
  const anchor = new Float32Array(4)
  const orientation = new Float32Array(4)
  const size = new Float32Array(4)
  const fixture = new Float32Array(4)
  const source = new Float32Array(4)
  for (const s of shafts) {
    if (![1, -1].includes(s.sign) || !(s.levels >= 2 && s.half > 0 && s.rise > 0 && s.run > 0 && s.turn > 0)
      || !Number.isFinite(s.x + s.z + s.base + s.angle + s.lamp + s.drop + s.topDrop + s.front + s.back + s.halfX + s.halfZ)) {
      throw new Error('楼梯反射探针的空间或灯位无效')
    }
  }
  const plan = shafts.map(s => ({ ...s, c: Math.cos(s.angle), s: Math.sin(s.angle) }))
  let bound
  return {
    uniforms: {
      shaftAnchor: { value: anchor },
      shaftRotation: { value: orientation },
      shaftSize: { value: size },
      shaftLamp: { value: fixture },
      shaftSource: { value: source },
    },
    update({ x, z, foot, flying }) {
      let nearest, distance = 4.6
      if (!flying) for (const s of plan) {
        if (foot < s.base - .35 || foot > s.base + s.rise * (s.levels - 1) + .35) continue
        const dx = x - s.x, dz = z - s.z
        const u = Math.abs(s.c * dx - s.s * dz)
        const v = s.sign * (s.s * dx + s.c * dz)
        // 只允许从梯口向里看，后墙与侧边的邻室不使用本井探针。
        const gap = Math.max(0, -v, 2 * (u - s.half) + Math.max(0, v) * .24, 4 * (v - s.run - s.turn) + 1)
        if (gap < distance) {
          nearest = s
          distance = gap
        }
      }
      if (!nearest) {
        anchor[3] = 0
        return
      }
      if (bound !== nearest) {
        const s = bound = nearest
        anchor.set([s.x, s.base, s.z])
        orientation.set([s.c, s.s, s.sign, s.levels - 1])
        size.set([s.half, s.run, s.turn, s.rise])
        fixture.set([s.lamp, s.drop, s.topDrop, s.back])
        source.set([s.halfX, s.halfZ, s.front, s.round ? 1 : 0])
      }
      const t = Math.min(1, (4.6 - distance) / 3)
      anchor[3] = t * t * (3 - 2 * t)
    },
  }
}

// 用横纵两个平滑积分近似在粗糙面上看到的矩形灯带或窗洞。
// 小于反射锥截面的灯罩会自然变暗，远处不会扩成等亮的大白块。
export const shaftLight = `
  uniform vec4 shaftAnchor, shaftRotation, shaftSize, shaftLamp, shaftSource;
  float softPanel(vec2 atPoint,vec2 halfSize,float cone){
    vec2 a=smoothstep(vec2(-cone),vec2(cone),atPoint+halfSize);
    vec2 b=smoothstep(vec2(-cone),vec2(cone),atPoint-halfSize);
    return (a.x-b.x)*(a.y-b.y);
  }
  vec3 shaftLocal(vec3 v){
    return vec3(dot(v.xz,shaftRotation.xy*vec2(1.,-1.)),v.y,
                shaftRotation.z*dot(v.xz,shaftRotation.yx));
  }
  // 平面镜像只覆盖平台。脚面高度由连续斜坡给出，不能让踏步沿着脚下高度轮流变成镜子。
  float shaftDeck(vec3 point){
    if(shaftAnchor.w<.001)return 1.;
    vec3 q=shaftLocal(point-shaftAnchor.xyz);
    if(q.y<-.01||q.y>shaftSize.w*shaftRotation.w+.01||abs(q.x)>=shaftSize.x)return 1.;
    return q.z>.02&&q.z<shaftSize.y-.027?0.:1.;
  }
  vec3 shaftLightAt(vec3 point,vec3 direction,float coat,vec3 sky,vec3 lamp){
    if(shaftAnchor.w<.001)return vec3(0.);
    vec3 p=shaftLocal(point-shaftAnchor.xyz);
    float width=shaftSize.x,run=shaftSize.y,endZ=run+shaftSize.z,rise=shaftSize.w;
    if(abs(p.x)>width+.01 || p.z<-.012 || p.z>endZ+.02)return vec3(0.);
    float slope=.5*rise/run;
    float tread=p.x<0.?slope: -slope;
    float floorY=.5*rise+tread*min(0.,p.z-run);
    float level=floor((p.y-floorY+.06)/rise);
    p.y-=level*rise;
    if(level<0.||level>=shaftRotation.w||p.y>floorY+1.18)return vec3(0.);
    vec3 ray=shaftLocal(direction);
    float spread=mix(.32,.049,coat);
    float last=step(shaftRotation.w-1.,level);
    // 向上看乳白罩或灯管时先过梯段末端，光线在楼板外侧才可达灯面。
    float lampY=.5*rise+rise-mix(shaftLamp.y,shaftLamp.z,last);
    float d=(lampY-p.y)/max(.015,ray.y);
    vec2 hit=p.xz+ray.xz*d;
    float cone=.024+spread*max(.04,d);
    float light=0.;
    if(ray.y>.015&&d>0.&&d<11.){
      float clearance=ray.y-tread*ray.z;
      float visible=smoothstep(-.14,.18,clearance+.34*(p.y-floorY));
      float cover=1.-smoothstep(width*.83,width+.18,abs(hit.x));
      // 灯具与房间对应。圆盘选实际半径，日光灯的反射保留长短轴差异。
      vec2 delta=hit-vec2(0.,shaftLamp.x);
      if(shaftSource.w>.5)delta=vec2(length(delta),0.);
      light=softPanel(delta,shaftSource.xy,cone);
      light*=visible*cover;
    }
    float opening=0.;
    if(abs(ray.z)>.024){
      bool front=ray.z<0.;
      d=max(.0,((front?0.:endZ)-p.z)/ray.z);
      vec2 q=p.xy+ray.xy*d;
      cone=.051+spread*d;
      if(front){
        vec2 span=vec2(.5*width-.093,.5*(rise-.71));
        vec2 left=vec2(-.5*width,.09+span.y);
        vec2 right=left+vec2(width,rise);
        opening=softPanel(q-left,span,cone)+softPanel(q-right,span,cone);
      }else{
        vec2 span=vec2(width-.086,.5*(rise-1.25));
        opening=softPanel(q-vec2(0.,.5*rise+1.03+span.y),span,cone);
      }
      float reaches=smoothstep(.0,.165,d)*(1.-smoothstep(6.,12.,d));
      // 阻断穿过上一跑或平台楼板的反射线。楼梯口的左右两扇开口相差一个层高。
      float travel=clamp((run-p.z)/ray.z,0.,max(d,0.));
      float above=p.y+travel*ray.y-.5*rise;
      float sameSide=1.-smoothstep(.0,.25,-p.x*q.x)*(1.-smoothstep(run-.4,run+.04,p.z));
      float through=front?sameSide*shaftSource.z:shaftLamp.w;
      if(travel>0.)through*=smoothstep(-.12,.18,above)*(1.-smoothstep(rise-.34,rise-.07,above));
      opening*=through*reaches;
      // 从墙裙斜看向踏步时只留走廊漫射到石面上的宽光。
      if(front&&ray.y<0.){
        float fall=max(.018,tread*ray.z-ray.y);
        float floorHit=p.z+ray.z*max(.0,p.y-floorY)/fall;
        float bounce=.21*(1.-smoothstep(.1,run,floorHit))*smoothstep(-.25,.16,floorHit);
        opening+=bounce*sameSide*shaftSource.z;
      }
    }
    return shaftAnchor.w*(sky*opening+lamp*light);
  }
`
