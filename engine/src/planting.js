import { canopyLight, shootVigor, weatherWind } from './canopy.js'

// 种子只取自这一棵的落点。增删或调换别的树，不改变枝形、发芽位置和落叶起点。
function sequence(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
}
const tau = 2 * Math.PI

// 一簇叶片共用透明贴图。直接构造像素，模型导出和浏览器使用同一份轮廓。
function cluster(T) {
  const pixels = new Uint8Array(256 * 256 * 4)
  const random = sequence(5729)
  for (let i = 0; i < 139; i++) {
    const a = random() * tau, distance = Math.sqrt(random()) * 109
    const x = 128 + Math.sin(a) * distance, y = 128 + Math.cos(a) * distance
    const heading = a + random() - .5
    const cos = Math.cos(heading), sin = Math.sin(heading)
    const w = 4.6 + random() * 4, h = 9.5 + random() * 8
    const brightness = 121 + random() * 119
    for (let py = Math.floor(y - h); py <= y + h; py++) {
      for (let px = Math.floor(x - h); px <= x + h; px++) {
        const u = ((px - x) * cos - (py - y) * sin) / w
        const v = ((px - x) * sin + (py - y) * cos) / h
        if (u * u + v * v + .32 * Math.abs(u * v) > 1) continue
        const t = (py * 256 + px) * 4
        const c = Math.min(255, Math.floor(brightness + (Math.abs(u) < .08 ? 14 : 0)))
        pixels[t] = pixels[t + 1] = c
        pixels[t + 2] = c * .89
        pixels[t + 3] = 255
      }
    }
  }
  const map = new T.DataTexture(pixels, 256, 256)
  map.generateMipmaps = true
  map.minFilter = T.LinearMipmapLinearFilter
  map.magFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

// 少量近景乔木的标准做法。学校有实测枝梢或自有模型时，直接传 deciduous 和 crowns。
export function plantTrees(T, scene, trees, climate = { rain: 0, snow: 0 }) {
  for (const tree of trees) {
    if (!Array.isArray(tree) || tree.length !== 5 || !tree.every(Number.isFinite) || tree[3] <= 0 || tree[4] <= 0)
      throw new RangeError('trees 每棵树须为 [x, 地面标高, z, 树高, 冠半径]，尺寸须为正')
  }
  const branches = [], foliage = [], crowns = [], exposure = []
  const up = new T.Vector3(0, 1, 0)
  const scale = new T.Vector3(), rotation = new T.Quaternion(), angles = new T.Euler()
  for (const [x, y, z, height, radius] of trees) {
    const random = sequence(Math.imul(Math.round(x * 100), 73856093) ^ Math.imul(Math.round(z * 100), 19349663))
    const wood = [], tips = []
    let spread = 0, peak = 0
    function grow(base, length, a, lean, diameter, level) {
      const d = new T.Vector3(Math.sin(a) * Math.sin(lean), Math.cos(lean), Math.cos(a) * Math.sin(lean))
      const end = base.clone().addScaledVector(d, length)
      wood.push([base, end, diameter])
      spread = Math.max(spread, Math.hypot(end.x, end.z))
      peak = Math.max(peak, end.y)
      if (!level) {
        tips.push(end)
        return
      }
      for (let i = 0; i < 3; i++) {
        const heading = a + (i - 1) * (1 + random())
        const vigor = shootVigor(x + end.x, y + end.y, z + end.z, heading)
        grow(end, length * (.59 + random() * .23 + .064 * vigor), heading,
          Math.min(1.94, lean * .64 + random() * 1.09), diameter * .55, level - 1)
      }
    }
    grow(new T.Vector3(), height * .36, random() * tau, .03, height * .0205, height < 4 ? 4 : 5)
    // 所有端点只换算一次，保证三叉相接。以实填树高、冠幅校准每棵树的尺寸。
    const size = Math.min(1.14, radius * .39, height * .16)
    const width = (radius - size * .36) / spread
    const rise = (height - size * .33) / peak
    wood[0][0].set(x, y, z)
    for (const [base, end, r] of wood) {
      end.set(x + end.x * width, y + end.y * rise, z + end.z * width)
      const axis = end.clone().sub(base)
      scale.set(r, axis.length() * 1.06, r)
      rotation.setFromUnitVectors(up, axis.normalize())
      branches.push(new T.Matrix4().compose(base.clone().lerp(end, .5), rotation, scale))
    }
    for (const tip of tips) {
      // 三个交叉叶片共用一字节。树冠的上缘和侧缘透天光，靠近树心的叶片由周围枝梢遮挡。
      const rim = Math.hypot(tip.x - x, tip.z - z) / radius
      const sky = T.MathUtils.smoothstep((tip.y - y) / height, .41, .98)
      exposure.push(Math.round(255*Math.min(1, .08 + .45*rim + .55*sky)))
      for (let j = 0; j < 3; j++) {
        scale.setScalar(size * (.89 + .2 * random()))
        rotation.setFromEuler(angles.set(random() * 2.4, random() * tau, random() * tau))
        foliage.push(new T.Matrix4().compose(tip, rotation, scale))
      }
    }
    crowns.push([x, y, z, height, radius, tips.map(tip => tip.toArray())])
  }
  const group = new T.Group()
  group.name = 'campus-trees'
  function batch(geometry, material, matrices) {
    const mesh = new T.InstancedMesh(geometry, material, matrices.length)
    matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
  }
  batch(new T.CylinderGeometry(.65, 1, 1, 6), new T.MeshLambertMaterial({ color: 0x67564b }), branches)
  const material = new T.MeshLambertMaterial({
    color: 0x799849, side: T.DoubleSide, map: cluster(T), alphaTest: .37,
  })
  const phase = { value: 0 }
  // 即使在固定机位不推进时钟，切换天气后阴影和叶片也读取同一组数值。
  const shower = { get value() { return climate.rain } }
  const snowCover = { get value() { return climate.snow } }
  function bend(shader) {
    shader.uniforms.campusWind = phase
    shader.vertexShader = weatherWind(shader, shower, snowCover) + 'uniform float campusWind;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
       mat3 basis = mat3(instanceMatrix);
       vec3 offset = bendShoot(instanceMatrix[3].xyz, campusWind, .96, .044);
       transformed += (offset * basis) / dot(basis[0], basis[0]);`,
    )
  }
  material.onBeforeCompile = (shader) => {
    bend(shader)
    const shade = 'varying float vCrownExposure;\n'
    shader.vertexShader = shade + 'attribute float crownExposure;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n vCrownExposure = crownExposure;',
    )
    shader.fragmentShader = canopyLight + shade + shader.fragmentShader
      .replace('#include <map_fragment>', `
        #include <map_fragment>
        float detail = leafResolution(fwidth(vMapUv),1.-smoothstep(12.,66.,length(vViewPosition)));
        float blade = sampledDiffuseColor.g / max(.15,sampledDiffuseColor.a);
        float openLeaf = .61*vCrownExposure + .39*smoothstep(.45,.93,blade);
        diffuseColor.rgb = leafLayer(diffuseColor.rgb,openLeaf,detail)*(.79+.35*vCrownExposure);
      `)
      .replace('#include <lights_fragment_end>', `
        #include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0 && NUM_HEMI_LIGHTS > 0
          vec3 eye = normalize(vViewPosition), sunDir = directionalLights[0].direction;
          reflectedLight.indirectDiffuse += leafTransmission(diffuseColor.rgb, eye, normal, sunDir,
            directLight.color, hemisphereLights[0].skyColor, openLeaf, detail);
          reflectedLight.directDiffuse += directLight.color*.012*openLeaf*leafGlint(eye,normal,sunDir,detail,true);
        #endif`)
  }
  const leaves = new T.PlaneGeometry(1, .86)
  leaves.setAttribute('crownExposure', new T.InstancedBufferAttribute(Uint8Array.from(exposure), 1, true, 3))
  batch(leaves, material, foliage)
  scene.add(group)
  return {
    material, crowns, bend,
    update(dt) {
      phase.value = (phase.value + dt * (1.38 + climate.rain)) % (32 * Math.PI)
    },
    dispose() {
      group.removeFromParent()
      for (const mesh of group.children) {
        mesh.geometry.dispose()
        mesh.material.map?.dispose()
        mesh.material.dispose()
        mesh.dispose()
      }
    },
  }
}
