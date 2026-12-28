const vertexShader = /* glsl */ `
  varying vec2 st;
  void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}
`

// 复用一个三角形，避免全屏矩形中间的重复片元。材质与纹理归当前管线所有。
export function screenPass(T, settings) {
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute([-1,-1,0, 3,-1,0, -1,3,0],3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute([0,0, 2,0, 0,2],2))
  const material = new T.ShaderMaterial({ vertexShader, ...settings, depthTest: false, depthWrite: false })
  const screen = new T.Mesh(geometry,material)
  screen.frustumCulled = false
  const camera = new T.OrthographicCamera(-1,1,1,-1,0,1)
  return {
    material,
    render(renderer) { renderer.render(screen,camera) },
    dispose() { material.dispose(); geometry.dispose() },
  }
}
