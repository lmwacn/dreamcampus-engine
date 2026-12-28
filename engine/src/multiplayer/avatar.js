// 实例的非等比缩放由 Three.js 的法线变换处理。柔和的顶光和轮廓光让
// 同一颜色在逆光、室内和夜晚都容易辨认，雾效、遮挡和色彩空间仍由场景处理。
function finish(T) {
  const material = new T.MeshBasicMaterial()
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute float isHead; varying vec3 face;\n' +
      shader.vertexShader.replace('#include <color_vertex>', `
      #include <color_vertex>
      {
        face = normal * isHead;
        #include <beginnormal_vertex>
        #include <defaultnormal_vertex>
        vec3 n = normalize(transformedNormal);
        float light = dot(n, vec3(-.48, .74, .47));
        float rim = pow(1. - clamp(n.z, 0., 1.), 3.);
        vColor.rgb *= .68 + .37 * light;
        vColor.rgb += .053 * rim + .08 * pow(max(light, 0.), 18.);
      }
    `)
    // 在球面上画五官，省去面片间的接缝和远距离闪烁。
    shader.fragmentShader = 'varying vec3 face;\n' +
      shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        float aa = clamp(.6 * fwidth(face.y), .006, .06);
        if (face.z < -.2) {
          vec2 p = normalize(face).xy;
          p.x = abs(p.x);
          float mask = length(vec2(p.x, p.y * 1.14)) - .735;
          float eye = length(vec2(p.x - .25, (p.y - .065) * .59)) - .076;
          float u = min(p.x, .15);
          float smile = length(vec2(p.x - u, p.y + .26 - 2.7 * u * u)) - .026;
          vec3 paper = vec3(1., .95, .83) * (.86 + .16 * p.y);
          vec3 paint = mix(vec3(.011, .02, .04), paper, smoothstep(-aa, aa, min(eye, smile)));
          diffuseColor.rgb = mix(paint, diffuseColor.rgb, smoothstep(-aa, aa, mask));
        }
      `)
  }
  return material
}

function groundShadow(T) {
  const geometry = new T.RingGeometry(0, 1, 20, 4)
  const points = geometry.getAttribute('position')
  const rgba = []
  for (let i = 0; i < points.count; i++) {
    const d = Math.hypot(points.getX(i), points.getY(i))
    rgba.push(.013, .016, .029, .32 * (1 - d * d) ** 3)
  }
  geometry.setAttribute('color', new T.Float32BufferAttribute(rgba, 4))
  const mesh = new T.Mesh(geometry, new T.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }))
  mesh.rotation.x = -Math.PI / 2
  return mesh
}

// 角色共享静态几何和材质，颜色、各关节的变换由每个玩家自己的实例缓冲保存。
const library = new WeakMap()
function acquire(T, jointCount, rodCount) {
  let parts = library.get(T)
  if (!parts) {
    const spheres = new T.SphereGeometry(1, 20, 12)
    const cylinders = new T.CylinderGeometry(1, 1, 1, 10, 1, true)
    const heads = new Float32Array(jointCount)
    heads[0] = 1
    spheres.setAttribute('isHead', new T.InstancedBufferAttribute(heads, 1))
    cylinders.setAttribute('isHead', new T.InstancedBufferAttribute(new Float32Array(rodCount), 1))
    parts = { spheres, cylinders, material: finish(T), shade: groundShadow(T), users: 0 }
    library.set(T, parts)
  }
  parts.users++
  return parts
}

// 局部原点在两脚之间，前方是 -Z。每人两批几何，再加一块地面接触影。
export function createAvatar(T, color) {
  const group = new T.Group()
  group.name = 'campus-avatar'
  const ink = 0x1b2639, white = 0xfff9e9
  const joints = [color, ink, color, ink, white, color]
  const ballColors = [color, color, color, ...joints, ...joints]
  const rodColors = [color, ink, color, ...Array(8).fill(ink)]
  const parts = acquire(T, ballColors.length, rodColors.length)
  function instances(geometry, colors) {
    const mesh = new T.InstancedMesh(geometry, parts.material, colors.length)
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    colors.forEach((value, i) => mesh.setColorAt(i, new T.Color(value)))
    // 动作改变四肢范围，避免沿用首次静止姿态算出的包围球。
    mesh.boundingSphere = new T.Sphere(new T.Vector3(0, .86, 0), 1.26)
    group.add(mesh)
    return mesh
  }
  const balls = instances(parts.spheres, ballColors)
  const rods = instances(parts.cylinders, rodColors)
  const shade = parts.shade.clone()
  group.add(shade)

  const vector = () => new T.Vector3()
  const hip = vector(), collar = vector(), head = vector(), shoulder = vector()
  const elbow = vector(), hand = vector(), knee = vector(), foot = vector()
  const a = vector(), b = vector(), midpoint = vector(), axis = vector(), scale = vector()
  const up = new T.Vector3(0, 1, 0), rotation = new T.Quaternion(), matrix = new T.Matrix4()
  let sphere, cylinder
  function ball(p, x, y = x, z = x) {
    matrix.makeScale(x, y, z).setPosition(p)
    balls.setMatrixAt(sphere++, matrix)
  }
  function rod(start, end, radius) {
    axis.subVectors(end, start)
    const length = axis.length()
    rotation.setFromUnitVectors(up, axis.normalize())
    midpoint.addVectors(start, end).multiplyScalar(.5)
    matrix.compose(midpoint, rotation, scale.set(radius, length, radius))
    rods.setMatrixAt(cylinder++, matrix)
  }

  const weights = { walk: 0, run: 0, jump: 0, fly: 0, sit: 0, crouch: 0, wave: 0 }
  let previous, phase = 0, waving = 0, height, settled = false
  function update(pose, dt) {
    const { x, y, z, yaw, action } = pose
    group.position.set(x, y, z)
    group.rotation.y = -yaw
    if (previous === action && settled) return height

    if (action === 'wave' && previous !== action) waving = 0
    waving += dt
    const blend = previous === undefined ? 1 : 1 - Math.exp(-15 * dt)
    settled = true
    for (const key in weights) {
      const target = Number(key === action)
      weights[key] += (target - weights[key]) * blend
      if (Math.abs(weights[key] - target) < .001) weights[key] = target
      else settled = false
    }
    previous = action
    const { walk, run, jump, fly, sit, crouch } = weights
    const wave = weights.wave * T.MathUtils.smoothstep(Math.min(waving, 2.2 - waving), 0, .27)
    const move = walk + run
    if (move || (action === 'wave' && waving < 2.2)) settled = false
    phase += dt * (10 * walk + 16 * run)
    const step = Math.cos(phase), swing = Math.sin(phase)

    sphere = cylinder = 0
    const lean = .046 * walk + .14 * run + .09 * jump + .24 * fly + .23 * crouch
    const dip = (.056 * walk + .124 * run) * step * step
    hip.set(0, .863 - dip - .77 * sit - .57 * crouch - .04 * fly, .12 * crouch)
    collar.set(0, hip.y + Math.sqrt(.47 ** 2 - lean ** 2), hip.z - lean)
    head.set(0, collar.y + .245, collar.z - .065 * (crouch + fly))
    height = head.y + .222
    ball(head, .222)
    ball(hip, .072)
    ball(collar, .069)
    rod(hip, collar, .063)
    rod(collar, head, .043)
    rod(a.copy(collar).setX(-.127), b.copy(collar).setX(.127), .04)

    for (const side of [-1, 1]) {
      const stride = side * step
      const lift = Math.max(0, -side * swing)
      foot.set(
        side * (.133 - .05 * move + .08 * (sit + crouch + fly)),
        .08 + lift * (.14 * walk + .235 * run) + .055 * fly + (side > 0 ? .02 : .23) * jump,
        -stride * (.28 * walk + .432 * run) - .63 * sit - .08 * crouch + .25 * fly + side * .22 * jump,
      )
      // 从足底和髋部反解膝盖，两段等长的腿朝前折。支撑脚始终贴地，摆动脚才抬起。
      const dy = hip.y - foot.y, dz = hip.z - foot.z
      const bend = .5 * Math.sqrt(Math.max(0, .8 ** 2 - hip.distanceToSquared(foot))) / Math.hypot(dy, dz)
      knee.lerpVectors(hip, foot, .5)
      knee.y += dz * bend
      knee.z -= dy * bend

      shoulder.copy(collar).setX(side * .127)
      const upper = -.17 - .45 * run - stride * (.62 * walk + .99 * run)
      const lower = upper + .30 + .25 * walk + 1.12 * run
      elbow.set(side * .205, shoulder.y - .28 * Math.cos(upper), shoulder.z - .28 * Math.sin(upper))
      hand.set(side * .235, elbow.y - .295 * Math.cos(lower), elbow.z - .295 * Math.sin(lower))
      if (jump || fly) {
        elbow.lerp(a.set(side * .404, shoulder.y + .12 * jump, shoulder.z + .035), jump + fly)
        hand.lerp(a.set(side * .69, shoulder.y + .26 * jump, shoulder.z + .11 * fly), jump + fly)
      }
      if (sit || crouch) {
        elbow.lerp(a.set(side * .205, shoulder.y - .18, shoulder.z - .18), sit + crouch)
        hand.lerp(a.set(side * .166, knee.y + .075, knee.z - .08), sit + crouch)
      }
      if (side > 0 && wave) {
        const turn = .37 + .55 * Math.sin(waving * 11)
        elbow.lerp(a.set(.41, collar.y + .043, -.025), wave)
        hand.lerp(a.set(.41 + .293 * Math.sin(turn), collar.y + .043 + .293 * Math.cos(turn), -.075), wave)
      }
      ball(shoulder, .051)
      ball(elbow, .043)
      ball(hand, .061)
      ball(knee, .047)
      ball(a.set(foot.x, foot.y - .048, foot.z - .039), .071, .032, .128)
      ball(a.set(foot.x, foot.y - .009, foot.z - .039), .072, .052, .126)
      rod(shoulder, elbow, .032)
      rod(elbow, hand, .032)
      rod(hip, knee, .039)
      rod(knee, foot, .038)
    }
    balls.instanceMatrix.needsUpdate = rods.instanceMatrix.needsUpdate = true
    shade.visible = action !== 'fly' && action !== 'jump'
    shade.scale.set(.42 + sit * .06, .32 + .29 * sit + .2 * move, 1)
    shade.position.set(0, .009, -.025 - .225 * sit)
    return height
  }

  let released = false
  function dispose() {
    if (released) return
    released = true
    group.removeFromParent()
    rods.dispose()
    balls.dispose()
    if (--parts.users) return
    library.delete(T)
    parts.spheres.dispose()
    parts.cylinders.dispose()
    parts.material.dispose()
    shade.geometry.dispose()
    shade.material.dispose()
  }
  return {
    group, update, dispose,
    get animating() { return !settled },
  }
}
