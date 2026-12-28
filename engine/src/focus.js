import { screenPass } from './screenPass.js'

// 毫米。实时镜头和导出相机用同一入瞳上限。
const iris = 3.26, cinemaScale = 1.58
export const maxPupilDiameter = iris * cinemaScale

// 漫游放大时的近摄镜头。每个顶点从同一帧中心的深度估计物距，避免逐帧读回显存。
// 多点取样防止书页间的缝、枝隙和玻璃压条抢焦。计算用倒数米，与透视深度线性对应。
const shared = `
  uniform vec2 pixel, clip;
  uniform float fixedPower;
  uniform highp sampler2D depths;
  varying vec2 st;
  varying float focus;
  float distancePower(vec2 p) {
    return mix(clip.x,clip.y,texture2D(depths,p).x);
  }
`
const lens =
  shared +
  `
  void main(){
    st=uv;
    gl_Position=vec4(position.xy,0.,1.);
    if(fixedPower>=0.){focus=fixedPower;return;}
    vec2 area=pixel/max(pixel.x,pixel.y);
    vec2 meter=vec2(0.);
    for(int i=-3;i<=3;i++) for(int j=-3;j<=3;j++){
      vec2 p=vec2(float(i),float(j));
      float d=distancePower(vec2(.5)+p*.064*area);
      float weight=1./(1.+.094*dot(p,p));
      weight*=min(1.,d*d*.48)*min(d*d,9.)*(1.-smoothstep(6.,9.,d));
      meter+=weight*vec2(d,1.);
    }
    focus=meter.x/max(.0001,meter.y);
  }
`

// 用薄透镜的弥散圆半径估计离焦量。只采集覆盖当前像素的像点，远景虚化时
// 不把已对焦的花瓣、执手或笔杆涂到后面去。结果在转换到显示色彩空间前合并。
const defocus =
  shared +
  `
  uniform sampler2D exposed;
  uniform float aperture;
  vec3 readColor(vec2 uv) {
    vec4 v=texture2D(exposed,uv);
    #ifdef DISPLAY_ENCODED
      return sRGBTransferEOTF(v).rgb;
    #else
      return v.rgb;
    #endif
  }
  void main(){
    vec3 center=readColor(st);
    float d=distancePower(st);
    float scale=aperture*(fixedPower>0.?1.:smoothstep(.34,1.14,focus));
    float blur=min(abs(d-focus)*scale,8.);
    if(blur>.55){
      vec3 color=center;
      float total=1.;
      vec2 turn=vec2(.73736888,.67549029);
      vec2 dir=vec2(1.,0.);
      for(int i=0;i<LENS_SAMPLES;i++){
        dir=vec2(-dot(dir,turn),dot(dir,turn.yx*vec2(1.,-1.)));
        float offset=sqrt((float(i)+.55)/float(LENS_SAMPLES))*blur;
        vec2 p=st+pixel*dir*offset;
        float power=distancePower(p);
        float coverage=smoothstep(offset-.59,offset+.43,abs(power-focus)*scale);
        float nearSide=smoothstep(.009,.14,d-power);
        float weight=coverage*(1.-nearSide*.86);
        color+=readColor(p)*weight;
        total+=weight;
      }
      center=mix(center,color/total,smoothstep(.55,1.44,blur));
    }
    gl_FragColor=vec4(center,1.);
    #include <colorspace_fragment>
  }
`

// 普通步行不分配景深附件。可直接读取已有的显示编码留影，避免再复制一次整张照片。
export function createFocus(T, renderer, { depths, clip, pixel }, mobile,
  { zoomFocus = false, displayEncoded = false } = {}) {
  let target, pass, probe, readout
  const fixedPower = { value: -1 }
  let zoom = 0
  const aperture = { value: 0 }, exposed = { value: null }
  function expose(composite, output, camera, photo = false) {
    const cinema = photo && renderer.domElement.dataset.lens === 'cinema'
    zoom = zoomFocus ? T.MathUtils.smoothstep(camera.zoom, 1.37, 2.3) : 0
    const distance = cinema ? renderer.domElement.dataset.photoFocus ?? 'auto' : 'auto'
    fixedPower.value = distance === 'auto' ? -1 : distance === 'clear' ? 0 : 1 / Number(distance)
    if (cinema) zoom = cinemaScale
    if (!zoom) {
      renderer.setRenderTarget(output)
      composite.render(renderer)
      return
    }
    const { width, height } = renderer.domElement
    if (!pass) {
      pass = screenPass(T, {
        uniforms: { depths, clip, pixel, exposed, aperture, fixedPower },
        defines: { LENS_SAMPLES: mobile ? 12 : 24, DISPLAY_ENCODED: displayEncoded },
        vertexShader: lens, fragmentShader: defocus,
      })
    }
    // 以画面上实际的焦距（像素）乘以入瞳半径（米）。
    aperture.value = height * .5 * camera.projectionMatrix.elements[5] * (iris / 2000) * zoom
    if (displayEncoded) {
      exposed.value = composite.texture
    } else {
      target ??= new T.WebGLRenderTarget(width, height, { colorSpace: T.SRGBColorSpace, depthBuffer: false })
      target.setSize(width, height)
      renderer.setRenderTarget(target)
      composite.render(renderer)
      exposed.value = target.texture
    }
    renderer.setRenderTarget(output)
    pass.render(renderer)
  }
  // 只在留影需要记录焦距时读回一个像素。依次为焦平面距离（米）与有效入瞳直径（毫米）。
  expose.focus = () => {
    if (!zoom) return null
    if (fixedPower.value === 0) return null
    if (fixedPower.value > 0) return [1 / fixedPower.value, iris * zoom]
    if (!probe) {
      probe = new T.WebGLRenderTarget(1, 1, { depthBuffer: false })
      readout = screenPass(T, {
        uniforms: { depths, clip, pixel, fixedPower }, vertexShader: lens,
        fragmentShader: `
          varying float focus;
          void main(){
            float value=floor(clamp(focus,0.,9.)*7000.+.5);
            gl_FragColor=vec4(floor(value/256.),mod(value,256.),0.,255.)/255.;
          }
        `,
      })
    }
    const sample = new Uint8Array(4)
    const previous = renderer.getRenderTarget()
    renderer.setRenderTarget(probe)
    try {
      readout.render(renderer)
      renderer.readRenderTargetPixels(probe, 0, 0, 1, 1, sample)
    } finally {
      renderer.setRenderTarget(previous)
    }
    const power = (256 * sample[0] + sample[1]) / 7000
    const diameter = iris * zoom * T.MathUtils.smoothstep(power, .34, 1.14)
    return diameter < .01 ? null : [1 / power, diameter]
  }
  expose.dispose = () => {
    target?.dispose()
    pass?.dispose()
    probe?.dispose()
    readout?.dispose()
  }
  return expose
}
