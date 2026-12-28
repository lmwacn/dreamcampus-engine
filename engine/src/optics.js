import { depthDistance } from './depth.js'
import { screenPass } from './screenPass.js'
export { screenPass } from './screenPass.js'
export { createFocus, maxPupilDiameter } from './focus.js'

// 亮部提取保留三类输入。高动态范围可直接取白点以上能量；
// 深度可分辨室内外时对远窗单独测光；八位附件用 alpha 保存对数亮度。
const source = {
  hdr: /* glsl */ `
    vec4 highlight(vec2 uv){
      vec3 c=texture2D(image,uv).rgb;
      float y=dot(c,vec3(.2126,.7152,.0722));
      float shoulder=clamp(y-.84,0.,.4);
      float s=max(y-1.04,shoulder*shoulder*1.25);
      return vec4(c*(min(s,5.)/max(.001,y)),1.);
    }`,
  ldr: /* glsl */ `
    vec4 highlight(vec2 uv){
      vec3 c=texture2D(image,uv).rgb;
      float y=dot(c,vec3(.2126,.7152,.0722));
      return vec4(c*smoothstep(.75,1.,y)*.36,1.);
    }`,
  window: /* glsl */ `
    ${depthDistance}
    uniform highp sampler2D depthMap;
    uniform vec2 clip;
    uniform float interior;
    vec4 highlight(vec2 uv){
      vec3 c=texture2D(image,uv).rgb;
      float outside=smoothstep(6.,12.,campusDistance(texture2D(depthMap,uv).r,clip));
      float y=dot(c,vec3(.2126,.7152,.0722));
      float energy=smoothstep(.56,.94,y)+interior*outside*smoothstep(.12,.54,y);
      return vec4(c*energy,1.);
    }`,
  metered: /* glsl */ `
    uniform float gain;
    vec4 highlight(vec2 uv){
      vec3 c=texture2D(image,uv).rgb*gain;
      float y=dot(c,vec3(.213,.715,.072));
      return vec4(min(vec3(3.),c)*smoothstep(.46,1.18,y)/3.,clamp((log2(max(y/gain,.002))+9.)/12.,0.,1.));
    }`,
}

const kernels = {
  short: '.227027*center+.316216*pair(1.384615)+.070270*pair(3.230769)',
  soft: '.183*center+.2745*pair(1.422)+.101*pair(3.32)+.026*pair(5.25)+.007*pair(7.21)',
  wide: '.216*center+.221*pair(1.36)+.087*pair(3.36)+.043*pair(5.42)+.026*pair(7.43)+.015*pair(9.41)',
}

export function createHighlights(T, renderer, original, budget, { mode, gain, interior, clip }) {
  if (!Object.hasOwn(source, mode)) throw new RangeError('未知亮部提取方式 ' + mode)
  const metered = mode === 'metered'
  if (metered && !gain || mode === 'window' && (!clip || !interior || !original.depthTexture))
    throw new TypeError('亮部提取缺少对应的测光或深度输入')
  // 测光还会逐级缩小到一个像素。沿用主场景的精度，避免半浮点光照在这里量化成曝光台阶。
  const target = new T.WebGLRenderTarget(1,1,{
    depthBuffer:false, type:original.texture.type,
  })
  const sweep = target.clone()
  if (metered) {
    target.texture.generateMipmaps = true
    target.texture.minFilter = T.LinearMipmapLinearFilter
  }
  const delta = new T.Vector2(), axis = new T.Vector2()
  const extract = screenPass(T,{
    uniforms: {
      image:{value:original.texture}, delta:{value:delta},
      ...(metered && { gain }),
      ...(mode === 'window' && { depthMap:{value:original.depthTexture}, interior, clip }),
    },
    fragmentShader: /* glsl */ `
      varying vec2 st;
      uniform sampler2D image;
      uniform vec2 delta;
      ${source[mode]}
      void main(){
        vec2 b=delta*vec2(-1.,1.);
        gl_FragColor=.25*(highlight(st+delta)+highlight(st-delta)+highlight(st+b)+highlight(st-b));
      }`,
  })
  const kernel = budget.quality === 'performance' || mode === 'window' ? kernels.short : metered ? kernels.soft : kernels.wide
  const image = { value:target.texture }, streak = { value:0 }
  const blur = screenPass(T,{
    uniforms:{ image, axis:{value:axis}, streak },
    fragmentShader: /* glsl */ `
      varying vec2 st;
      uniform sampler2D image;
      uniform vec2 axis;
      uniform float streak;
      vec4 pair(float radius){
        return texture2D(image,st+axis*radius)+texture2D(image,st-axis*radius);
      }
      void main(){
        vec4 center=texture2D(image,st);
        vec4 c=${kernel};
        // 只在摄影时的横向低分辨率通道延展强光。保留测光 alpha，不带动全局曝光。
        if(streak>0.){
          vec3 tail=vec3(0.);
          for(int i=1;i<=20;i++){
            float r=float(i);
            vec3 a=texture2D(image,st+axis*r).rgb;
            vec3 b=texture2D(image,st-axis*r).rgb;
            tail+=(max(a-vec3(streak),vec3(0.))+max(b-vec3(streak),vec3(0.)))*(1.-r/21.);
          }
          c.rgb+=min(tail*.035,vec3(.85))*vec3(.72,.88,1.);
        }
        gl_FragColor=c;
      }`,
  })
  function draw(width,height,photo=false) {
    const h=Math.min(budget.bloomHeight,Math.ceil(height/4))
    const w=Math.max(1,Math.ceil(width*h/height))
    target.setSize(w,h)
    sweep.setSize(w,h)
    if (metered) delta.set(.26/w,.26/h)
    else delta.set(1/width,1/height)
    renderer.setRenderTarget(target)
    extract.render(renderer)
    const radius=mode==='hdr' ? T.MathUtils.clamp(Math.min(width,height)/820,.76,2.34) : mode==='window' ? 1.35 : 1
    axis.set(radius/w,0)
    image.value=target.texture
    const threshold = metered ? .44 : mode === 'ldr' ? .23 : .78
    streak.value=photo && renderer.domElement.dataset.lens==='cinema' ? threshold : 0
    renderer.setRenderTarget(sweep)
    blur.render(renderer)
    image.value=sweep.texture
    streak.value=0
    axis.set(0,radius/h)
    blur.material.uniformsNeedUpdate=true
    renderer.setRenderTarget(target)
    blur.render(renderer)
  }
  function dispose() { target.dispose(); sweep.dispose(); extract.dispose(); blur.dispose() }
  return { texture:target.texture, draw, dispose }
}
