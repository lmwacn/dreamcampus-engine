// 外窗局部坐标以毫米为单位，y 指向上方。水线和细珠固定在窗面上，镜头移动不改变轨迹。
// 返回 xy 为相对滴心的位置，z 为覆盖率，w 为凸度，供宿主的反射、折射或高光材质使用。
const code = `
  uniform float campusRunletTime, campusRunletRain;
  vec4 campusGlassDrop(vec2 mm, float aa) {
    if(campusRunletRain<=0. || aa>3.5)return vec4(0.);
    vec2 size=vec2(116.,392.);
    vec2 grid=mm/size;
    vec4 k=fract(floor(grid).xyxy*vec4(.1031,.1030,.0973,.1099)+.167);
    k+=dot(k,k.wzxy+33.33);
    k=fract((k.xxyz+k.yzzw)*k.zywx);
    vec2 p=fract(grid)*size;
    // 各自蓄水，突破附着力后分两段下滑，中途短暂停顿。
    float phase=fract(campusRunletTime*(.095+.087*k.x)+k.w);
    float start=245.+121.*k.z;
    float distanceDown=(122.+96.*k.y)*(.52*smoothstep(.19,.47,phase)+.48*smoothstep(.51,.77,phase));
    float x=p.x-(18.+79.*k.y);
    if(abs(x)>12. || p.y>start+9.)return vec4(0.);
    float radius=(2.16+1.6*k.z)*(.36+.64*smoothstep(.01,.25,phase));
    float along=start-p.y;
    x-=1.53*sin(.062*along+6.28*k.w)+.68*sin(.192*along)+.018*(k.z-.5)*along;
    float y=distanceDown-along;
    float strength=campusRunletRain*smoothstep(0.,.105,phase)*(1.-smoothstep(.79,1.,phase));
    strength*=1.-smoothstep(1.65,3.5,aa);
    if(strength<=0.)return vec4(0.);
    vec2 bead=vec2(x*(1.+.19*clamp(y/radius,-.8,1.)),y*(.89-.22*sin(3.14159*phase)));
    float head=1.-smoothstep(radius-aa,radius+aa,length(bead));
    if(head>.01)return vec4(bead/radius,head*strength,.81);
    // 薄膜沿已滑过的路径逐渐收窄。残珠的位置取自窗格，不能跟着主水珠一起下滑。
    if(y<=0. || along<0.)return vec4(0.);
    float trail=(1.-smoothstep(7.,138.,y))*smoothstep(0.,9.,along);
    float pulse=.5+.5*sin(along*.45+k.x*17.);
    float width=(.48+.52*pulse+.63*exp(-y*.083))*trail;
    float rim=1.-smoothstep(width-aa,width+aa,abs(x));
    float film=rim*.47*trail*min(1.,width/aa);
    return vec4(clamp(x/max(.01,width),-1.,1.),.19*pulse,film*strength,.46);
  }
`

export function rainOnGlass(shader, sky) {
  if (!sky?.campusRainTime || !sky.campusStorm || shader.uniforms.campusRunletTime)
    throw new TypeError('窗面雨迹需要天空时钟且不能重复绑定')
  shader.uniforms.campusRunletTime = sky.campusRainTime
  shader.uniforms.campusRunletRain = sky.campusStorm
  shader.fragmentShader = code + shader.fragmentShader
}
