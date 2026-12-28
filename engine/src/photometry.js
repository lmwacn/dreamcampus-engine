import { depthDistance } from './depth.js'

export function photoEV(canvas) {
  return canvas.dataset.lens === 'cinema' ? Number(canvas.dataset.photoEV ?? 0) : 0
}

// 在各校已有的半分辨率遮蔽计算中，复用深度采样，第二张图记录有色反弹光和接触阴影。
// 光只从法线前方的真实邻面传来。屏幕边缘的截断射线、远处天空及材质自身不参与。
export const gatherLight = `
  layout(location = 1) out highp vec4 localLight;
  uniform float sampleAngle;
  void gatherSurface(inout vec4 flux, sampler2D sourceMap, vec2 uv, float cosine, float invD,
                     float d2, float valid, float metresPerPixel, float stride){
    float facing=max(0.,(cosine-max(.00048,.14*metresPerPixel))*invD-.072);
    float reach=1.-smoothstep(.017,2.65,d2);
    float w=facing*reach*valid;
    // 局部接触按米限定宽度。一个像素盖过整个接触带时逐渐交给大范围遮蔽。
    float width=.091+min(.047,metresPerPixel*1.65);
    flux.a+=w*max(0.,1.-d2/(width*width))*(1.-smoothstep(.028,.085,metresPerPixel));
    if(stride>0. && w>0.){
      vec3 c=textureLod(sourceMap,uv,0.).rgb;
      float peak=max(c.r,max(c.g,c.b));
      // 近处桌面和墙面保留漫反射颜色。给远处和亮窗逐渐降权，避免光晕贴在前景。
      flux.rgb+=c*(w*stride/(1.+.68*peak+.74*d2));
    }
  }
  void storeSurface(vec4 energy,float depthInMetres,float count){
    float nearField=1.-smoothstep(6.,27.,depthInMetres);
    vec4 q=energy*(nearField/count);
    localLight=vec4(sqrt(clamp(3.6*q.rgb,0.,1.)),clamp(4.5*q.a,0.,1.));
  }
`

export const applyLight = `
  uniform sampler2D localLightMap, campusMeter;
  uniform vec3 campusWhite;
  vec3 cameraLight(){
    vec2 ev=texelFetch(campusMeter,ivec2(0),0).rg;
    return campusWhite*exp2(2.*dot(ev,vec2(1.,1./255.))-1.);
  }
  vec3 indirectLight(vec3 color,vec4 field,float room){
    vec3 flux=field.rgb*field.rgb;
    float brightness=dot(color,vec3(.2126,.7152,.0722));
    float received=dot(flux,vec3(.2126,.7152,.0722));
    float matte=1.-smoothstep(.33,.93,brightness);
    // 反弹光保留两次漫反射的色泽。浅色地砖托亮桌底，暗色物体附近只加深贴地处。
    vec3 reflected=mix(vec3(received),flux,1.19);
    vec3 energy=clamp(reflected,vec3(0.),vec3(.51));
    vec3 diffuse=sqrt(max(color,vec3(0.)))*energy*mix(.25,.455,room);
    // 脚边、墙根的遮挡也作用于反弹光。浅地砖上保留一条窄的接触影。
    float contact=field.a*(.26+.105*room)*(1.-.5*received);
    return (color+diffuse*matte)*(1.-mix(.23,1.,matte)*contact);
  }
`

const vertex = `
  varying vec2 st;
  void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}
`

// 只画一个像素。取景中央权重大，亮窗只占一两个格时不会让室内骤然变暗。
// 用两个 8 位通道存每帧的 EV，避免低帧差被量化成零。全程留在 GPU 上。
const meterShader = `
  varying vec2 st;
  uniform sampler2D imageMap, previousMeter;
  uniform float targetGrey, day, stepTime, response;
  void main(){
    float ev=0., exposureWeight=0., highlights=0.;
    for(int i=0;i<144;i++){
      vec2 uv=vec2((float(i%16)+.5)/16.,(float(i/16)+.5)/9.);
      vec2 off=(uv-.5)*vec2(1.87,2.06);
      float w=1./(1.+2.42*dot(off,off));
      vec3 rgb=textureLod(imageMap,uv,0.).rgb;
      float luma=dot(rgb,vec3(.2126,.7152,.0722));
      ev+=w*log2(clamp(luma,.012,1.35));
      exposureWeight+=w;
      highlights+=w*smoothstep(.47,1.18,luma);
    }
    float delta=targetGrey-ev/exposureWeight;
    float aim=(clamp(.25*delta,-.32,.39)-.13*highlights/exposureWeight)*response*day;
    vec2 last=texelFetch(previousMeter,ivec2(0),0).rg;
    float old=2.*dot(last,vec2(1.,1./255.))-1.;
    // 从室外到暗处比从室内看向亮窗恢复得慢。切场、截图及减少动态效果时直接测光。
    float rate=aim>old?2.55:5.6;
    float result=stepTime<0.?aim:mix(old,aim,1.-exp(-rate*stepTime));
    float v=(result*.5+.5)*255.;
    gl_FragColor=vec4(floor(v)/255.,fract(v),0.,1.);
  }
`

// 展示用颜色已过各校各自的色调曲线。历史 alpha 储存视空间的对数距离，不再采样上一帧的深度纹理。
const temporalShader = `
  ${depthDistance}
  varying vec2 st;
  uniform highp sampler2D sceneDepth;
  uniform sampler2D frame, previous;
  uniform vec2 pixel, zScale, lineScale;
  uniform mat4 previousClip;
  uniform float feedback;
  uniform bool steady, stopping;
  vec3 lightChroma(vec3 rgb){
    return vec3(dot(rgb,vec3(.25,.5,.25)),(rgb.r-rgb.b)*.5,(rgb.g-(rgb.r+rgb.b)*.5)*.5);
  }
  vec3 colorSpace(vec3 c){return c.x+vec3(c.y-c.z,c.z,-c.y-c.z);}
  vec3 neighbor(vec2 delta){return lightChroma(textureLod(frame,st+delta,0.).rgb);}
  // 两侧同时变亮或变暗才是窄线；墙角、台阶这类单侧边界保持原样。
  float ridge(float a,float b,float c){return max(min(a,c)-b,b-max(a,c));}
  vec3 thinLine(vec3 a,vec3 b,vec3 c,vec2 axis,float strength){
    if(strength==0.||max(abs(b.x-a.x),abs(b.x-c.x))<.03)return vec3(0.);
    // 相邻像素对同一条边取相同权重，线中心失去的覆盖率分还两侧，避免栅栏整片发白。
    float center=ridge(a.x,b.x,c.x);
    vec2 sides=vec2(ridge(neighbor(-2.*axis).x,a.x,b.x),ridge(b.x,c.x,neighbor(2.*axis).x));
    vec2 weight=smoothstep(.03,.18,max(sides,center))*strength;
    return weight.x*(a-b)+weight.y*(c-b);
  }
  void main(){
    vec3 rgb=texelFetch(frame,ivec2(gl_FragCoord.xy),0).rgb;
    float depth=texture2D(sceneDepth,st).r;
    float z=campusDistance(depth,zScale);
    float logDepth=log2(z);
    gl_FragColor=vec4(rgb,(logDepth+4.)/17.);
    // 贴门时近裁面可小于 6.25 厘米，超出历史 alpha 的对数范围时直接用本帧。
    if(feedback==0.||logDepth < -4.)return;
    float motion=0.,error=0.;
    vec2 line=vec2(0.);
    vec3 old;
    if(steady){
      vec4 sampleBefore=texelFetch(previous,ivec2(gl_FragCoord.xy),0);
      old=sampleBefore.rgb;
      error=abs(sampleBefore.a*17.-4.-logDepth);
    }else{
      if(depth>=1.)return;
      vec4 clip=previousClip*vec4(st*2.-1.,depth*2.-1.,1.);
      if(clip.w<=0.)return;
      vec2 uv=clip.xy/clip.w*.5+.5;
      if(any(lessThan(min(uv,1.-uv),pixel)))return;
      vec4 sampleBefore=texture2D(previous,uv);
      error=abs(sampleBefore.a*17.-4.-log2(z*clip.w));
      vec2 drift=(uv-st)/pixel;
      motion=length(drift);
      // 按当前视锥和像素大小衡量远近。沿栏杆方向平移不应磨掉栏杆，斜移限制两轴总强度。
      line=smoothstep(.015,.16,abs(drift))*smoothstep(.012,.04,z*lineScale.x);
      line*=lineScale.y/max(1.,length(line));
      old=sampleBefore.rgb;
    }
    // 深度不符时仍可使用本帧覆盖率，绝不引入上一帧被遮住的颜色。
    if(all(equal(line,vec2(0.)))){
      if(!steady&&error>.121)return;
      if(all(lessThan(abs(old-rgb),vec3(.0001))))return;
    }
    vec3 base=lightChroma(rgb);
    vec2 dx=vec2(pixel.x,0.),dy=vec2(0.,pixel.y);
    vec3 left=neighbor(-dx),right=neighbor(dx),up=neighbor(dy),down=neighbor(-dy);
    vec3 low=min(base,min(min(left,right),min(up,down)));
    vec3 high=max(base,max(max(left,right),max(up,down)));
    // 运动物体没有相机运动矢量。约束旧颜色的明度和色差，摇动的叶片与门扇不会拖出长影。
    vec3 prev=lightChroma(old);
    float residual=abs(prev.x-base.x)+length(prev.yz-base.yz);
    if(steady){
      // 上一帧的窄线可能横跨两列，停步时两列都要恢复本帧。
      // 保留低对比区域的历史，避免适应曝光中的地面和倒影一起跳亮。
      if(stopping && z*lineScale.x>.012 && high.x-low.x>.03)return;
      // 细叶边缘的部分覆盖会改变深度。允许本帧邻域内的小变化，
      // 但门扇移开露出背景时，即使相邻像素还有门的颜色，也不保留旧边。
      float occlusion=smoothstep(.036,.119,error);
      float keep=1.-smoothstep(mix(.27,.095,occlusion),mix(.6,.29,occlusion),residual);
      vec3 nearColor=clamp(prev,low,high);
      gl_FragColor.rgb=colorSpace(mix(base,nearColor,keep*feedback));
      return;
    }
    float contrast=high.x-low.x;
    float trust=(1.-smoothstep(.036,.119,error))*(1.-smoothstep(.046,.19+.09*contrast,residual));
    vec3 adjust=thinLine(left,base,right,dx,line.x)+thinLine(down,base,up,dy,line.y);
    base+=adjust;
    // 窄线已有本帧的覆盖率估计，少用历史，避免移动时越积越糊。
    trust*=1.-.72*smoothstep(.005,.025,abs(adjust.x));
    vec3 span=min(vec3(.111,.037,.037),.66*(high-low)+.003);
    // 裁剪区间必须包含当前像素，历史只能沿旧色到原色的方向收敛。
    vec3 clipped=clamp(prev,max(low-.003,base-span),min(high+.003,base+span));
    float amount=feedback*trust*(1.-.63*smoothstep(18.,95.,motion));
    gl_FragColor.rgb=colorSpace(mix(base,clipped,amount));
  }
`
const copyShader = `
  varying vec2 st;
  uniform sampler2D result;
  void main(){
    gl_FragColor=vec4(texture2D(result,st).rgb,1.);
    #ifdef LINEAR_INPUT
      #include <colorspace_fragment>
    #endif
  }
`

// 重投影只在同一场景、相近机位和相邻帧间进行。用上一帧的完整投影矩阵，同时适应缩放和偏轴投影。
export function cameraCut(a, b, elapsed) {
  if (!a || elapsed > .48 || elapsed < 0) return true
  const m = a.elements, n = b.elements
  const gap = (m[12]-n[12])**2 + (m[13]-n[13])**2 + (m[14]-n[14])**2
  return gap > 2.25 || m[8]*n[8]+m[9]*n[9]+m[10]*n[10] < .91
}

// 普通透视投影只改近远裁面时，屏幕上的射线不动。仍需更新本帧的深度还原参数。
function sameFraming(a,b){
  // 按 WebGL 实际收到的浮点精度比较，忽略重算视锥时 near 参与乘除留下的尾差。
  for(let i=0;i<16;i++)if(i!==10&&i!==14&&Math.fround(a.elements[i])!==Math.fround(b.elements[i]))return false
  return true
}

// 用视线转角和中近景的视差估算本帧扫过的像素数。微动时仍按真实相机重投影，
// 仅固定遮蔽和反弹光的采样方向，避免一次很小的鼠标输入就让整屏重新抽样。
function sampleTurn(previous, lens, height) {
  const a = previous.elements, b = lens.matrixWorld.elements
  const turn = Math.hypot(b[8]-a[8], b[9]-a[9], b[10]-a[10])
  const travel = Math.hypot(b[12]-a[12], b[13]-a[13], b[14]-a[14])
  const focal = .5 * height * Math.abs(lens.projectionMatrix.elements[5])
  const pixels = focal * (turn + travel / 5)
  // 以 5 米处为参考。最外圈采样半径约为画面高度的 15%，转动时让它缓慢扫过相邻点。
  return Math.min(.12, Math.max(0, pixels - .25) / (.30 * height))
}

// 日落只中和少量暖色，阴雨与蓝调时刻略补红。绿色为基准，按线性亮度归一化。
// 不从画面平均颜色推断白点，以免镜头转向红砖、草坪或蓝玻璃时整幅画面变色。
export function cameraWhite(target, sky, cloud) {
  const warm = sky.warm * sky.daylight * (1 - cloud)
  const cool = .61 * cloud * sky.daylight + sky.blueHour
  const r = 1 - .029 * warm + .022 * cool
  const b = 1 + .049 * warm - .028 * cool
  return target.set(r, 1, b).multiplyScalar(1 / (.2126 * r + .7152 + .0722 * b))
}

export function createPhotometry(T, renderer, small, displayEncoded = false) {
  const target = () => new T.WebGLRenderTarget(1,1,{depthBuffer:false})
  let lastMeter=target(), meter=target(), previous=target(), resolved=target()
  const frame=target()
  // 直出 sRGB 的管线在显示空间融合。其余管线由 WebGL 对附件做 sRGB 编解码，在光照空间融合。
  if (!displayEncoded) for (const buffer of [previous,resolved,frame]) buffer.texture.colorSpace=T.SRGBColorSpace
  const camera=new T.OrthographicCamera(-1,1,1,-1,0,1)
  const plane=new T.PlaneGeometry(2,2)
  const lastWorld=new T.Matrix4(), lastProjection=new T.Matrix4(), lastClip=new T.Matrix4()
  const uniforms={campusMeter:{value:null},sampleAngle:{value:0},campusWhite:{value:new T.Vector3(1,1,1)}}
  const meterData={
    previousMeter:{value:null},imageMap:{value:null},stepTime:{value:0},targetGrey:{value:0},
    day:{value:0},response:{value:1},
  }
  const temporal={
    previous:{value:null},frame:{value:null},sceneDepth:{value:null},pixel:{value:new T.Vector2()},
    lineScale:{value:new T.Vector2()},
    zScale:{value:new T.Vector2()},previousClip:{value:new T.Matrix4()},feedback:{value:0},
    steady:{value:false},stopping:{value:false},
  }
  const screen={result:{value:null}}
  function makePass(data,fragmentShader){
    const mat=new T.ShaderMaterial({vertexShader:vertex,fragmentShader,uniforms:data,depthWrite:false,depthTest:false})
    const mesh=new T.Mesh(plane,mat)
    mesh.frustumCulled=false
    return mesh
  }
  const measure=makePass(meterData,meterShader)
  const resolve=makePass(temporal,temporalShader)
  const copy=makePass(screen,copyShader)
  if (!displayEncoded) copy.material.defines.LINEAR_INPUT=1
  let valid=false,available=false,lastKey,lastHour,stamp,phase=0
  function reset(){valid=available=false}
  function begin(lens, original, {
    key, hour, grey, day, sky, cloud=0, photo=false, response=1, instant=false, through=false, invalidate=false,
    now=performance.now()*.001,
  }){
    if(sky)cameraWhite(uniforms.campusWhite.value,sky,cloud)
    else uniforms.campusWhite.value.set(1,1,1)
    // 留影补偿只影响本次合成。测光历史和室内灯光不随快门改变。
    if(photo) uniforms.campusWhite.value.multiplyScalar(2**photoEV(renderer.domElement))
    const w=original.width,h=original.height
    const dt=now-stamp
    // 跨门、连廊和楼梯只是局部坐标改变。曝光可以衔接，但绝不能用新坐标去搬旧图。
    // 探针重拍只更新反射，不会让眼睛立刻适应亮处。长时间失焦、换画幅或跳时仍重新测光。
    const discontinuity=!valid || instant || dt>.48 || dt<0 ||
      Math.abs(hour-lastHour)>.38 || frame.width!==w || frame.height!==h
    const cut=discontinuity || (!through && (lastKey!==key || cameraCut(lastWorld,lens.matrixWorld,dt)))
    if(cut||through||invalidate)available=false
    stamp=now
    lastKey=key
    lastHour=hour
    meterData.previousMeter.value=lastMeter.texture
    meterData.imageMap.value=original.texture
    meterData.targetGrey.value=grey
    meterData.day.value=day
    meterData.response.value=response
    meterData.stepTime.value=cut?-1:Math.min(.18,dt)
    renderer.setRenderTarget(meter)
    renderer.render(measure,camera)
    uniforms.campusMeter.value=meter.texture
    const old=lastMeter
    lastMeter=meter
    meter=old
    // 反射探针更新只使历史颜色失效，原地刷新时不应重置采样方向。
    const moved=!lastWorld.equals(lens.matrixWorld)
    if(cut||through)phase=0
    else if(moved)phase=(phase+sampleTurn(lastWorld,lens,h))%(2*Math.PI)
    uniforms.sampleAngle.value=phase
    // 同一机位直接按像素对齐，绕开远景矩阵相乘后放大的舍入误差。变焦仍要重投影。
    const wasMoving=temporal.feedback.value>0&&!temporal.steady.value
    temporal.steady.value=available&&!moved&&sameFraming(lastProjection,lens.projectionMatrix)
    temporal.stopping.value=wasMoving&&temporal.steady.value
    if(!temporal.steady.value){
      temporal.previousClip.value.copy(lastClip).multiply(lens.matrixWorld).multiply(lens.projectionMatrixInverse)
    }
    temporal.zScale.value.set(1/lens.near,1/lens.far)
    temporal.lineScale.value.set(2/(h*lens.projectionMatrix.elements[5]),original.samples>1 ? .085 : .14)
    temporal.pixel.value.set(1/w,1/h)
    temporal.sceneDepth.value=original.depthTexture
    // 静止时只在本帧的局部色域内平滑。帧间隔越长，雨丝等旧细节的权重越低。
    if(!available)temporal.feedback.value=0
    else if(temporal.steady.value)temporal.feedback.value=Math.min(.72,Math.exp(-dt/.28))
    else temporal.feedback.value=(small?.57:.66)*Math.min(1,.09/Math.max(.001,dt))
    lastWorld.copy(lens.matrixWorld)
    lastProjection.copy(lens.projectionMatrix)
    lastClip.multiplyMatrices(lens.projectionMatrix,lens.matrixWorldInverse)
    frame.setSize(w,h)
    valid=true
  }
  function present(input=frame, useHistory=true){
    // 静态照片已有全帧超采样。原样输出并清空时间历史，不能在切回漫游首帧叠加照片。
    let image=input.texture
    if(useHistory){
      resolved.setSize(input.width,input.height)
      temporal.previous.value=previous.texture
      temporal.frame.value=image
      renderer.setRenderTarget(resolved)
      renderer.render(resolve,camera)
      image=resolved.texture
      const old=previous
      previous=resolved
      resolved=old
    }
    available=useHistory
    screen.result.value=image
    renderer.setRenderTarget(null)
    renderer.render(copy,camera)
  }
  function dispose(){
    for(const target of [meter,lastMeter,frame,resolved,previous])target.dispose()
    for(const pass of [measure,resolve,copy])pass.material.dispose()
    plane.dispose()
    reset()
  }
  return {begin,present,frame,uniforms,reset,dispose}
}
