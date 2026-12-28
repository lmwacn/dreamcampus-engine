// 同一批实例容纳换季的芽叶、上一次尚未落地的叶片和秋日偶尔被风吹落的叶片。
const capacity = 1400
const driftLimit = 48
function ease(a, b, t) {
  const x = Math.max(0, Math.min(1, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}
function randomFor(index) {
  let state = Math.imul(index + 1, 0x9e3779b1)
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
}

export function leafMotion(T, group, crowns, heightAt) {
  // 中脉略微内凹，两侧弧度和叶尖不对称。坐标原点位于叶片中段。
  const geo = new T.BufferGeometry()
  geo.setAttribute(
    'position',
    new T.Float32BufferAttribute(
      [
        0, 0, -0.08, -0.038, 0.012, -0.021, -0.029, 0.008, 0.034, 0.005, 0.014, 0.086, 0.034, 0.011,
        0.041, 0.04, 0.01, -0.015, 0, 0, -0.017, 0.002, 0.004, 0.037,
      ],
      3,
    ),
  )
  geo.setIndex([0, 1, 6, 0, 6, 5, 1, 2, 6, 2, 7, 6, 2, 3, 7, 7, 3, 4, 6, 7, 4, 6, 4, 5])
  geo.computeVertexNormals()
  const material = new T.MeshLambertMaterial({ side: T.DoubleSide })
  const mesh = new T.InstancedMesh(geo, material, capacity)
  const buds = [0xb4ce5d, 0x85ac3b, 0x9ac761].map((c) => new T.Color(c))
  const dry = [0xb97930, 0xb65920, 0xd5a446, 0x987133, 0xa98938].map((c) => new T.Color(c))
  mesh.name = 'seasonal-leaves'
  mesh.frustumCulled = false
  mesh.receiveShadow = true
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
  mesh.setColorAt(0, buds[0])
  mesh.instanceColor.setUsage(T.DynamicDrawUsage)
  mesh.visible = false
  group.add(mesh)
  const transform = new T.Object3D(),
    stem = new T.Vector3()
  let burst = [],
    drift = [],
    lastEye
  function nearby(eye, range) {
    const near = []
    for (let i = 0; i < crowns.length; i++) {
      const [x, y, z, h, r, tips] = crowns[i]
      const d = Math.hypot(x - eye.x, z - eye.z)
      if (d < range) near.push({ x, y, z, h, r, tips, d, index: i })
    }
    return near.sort((a, b) => a.d - b.d)
  }
  function spawn(tree, rand, i, growing) {
    const { x, y, z, h, r, tips } = tree
    const a = rand() * Math.PI * 2,
      b = rand() * 1.8 - 0.9
    const radius = r * Math.sqrt(1 - b * b) * (0.47 + rand() * 0.49)
    const tip = tips?.length ? tips[i % tips.length] : null
    const palette = growing ? buds : dry
    return {
      x: tip ? (tip.x ?? tip[0]) : x + radius * Math.cos(a),
      y: tip ? (tip.y ?? tip[1]) : y + h * (0.73 + b * 0.23),
      z: tip ? (tip.z ?? tip[2]) : z + radius * Math.sin(a),
      base: y,
      a,
      scale: 0.56 + rand() * 0.68,
      colour: palette[Math.floor(rand() * palette.length)],
      gust: 0.62 + rand() * 0.83,
      growing,
    }
  }
  function start(eye, time, growing, falling) {
    // 中途换季只取消还没有出现的那部分，已经离枝的继续落下，嫩芽沿原来的轴收拢。
    burst = burst.filter((l) => l.start < time && time < l.start + l.duration)
    for (const l of burst) if (l.growing) l.retire ??= time
    if (!growing && !falling) return
    for (const tree of nearby(eye, 38)) {
      if (growing && !tree.tips?.length) continue
      const rand = randomFor(tree.index)
      const count = Math.min(
        capacity - driftLimit - burst.length,
        Math.ceil((growing ? 140 : 76) * Math.min(1, 10 / tree.d)),
      )
      if (count <= 0) break
      const delay = rand()
      for (let i = 0; i < count; i++) {
        const leaf = spawn(tree, rand, i, growing)
        const stagger = 0.26 * delay + 0.74 * rand()
        leaf.start = time + (growing ? 3.6 * stagger : 1.52 + 2.91 * stagger)
        leaf.duration = growing ? 4.4 : 3.56
        burst.push(leaf)
      }
    }
  }
  function refresh(eye) {
    if (lastEye && Math.hypot(eye.x - lastEye.x, eye.z - lastEye.z) < 3.5) return
    lastEye = { x: eye.x, z: eye.z }
    drift = []
    for (const tree of nearby(eye, 26)) {
      if (drift.length >= driftLimit) break
      const rand = randomFor(tree.index + 7001)
      for (let i = 0; i < 2; i++) {
        const tip = Math.floor(rand() * (tree.tips?.length || 1))
        const leaf = spawn(tree, rand, tip, false)
        leaf.duration = 3.6 + rand() * 2.6
        leaf.period = 11 + rand() * 12
        leaf.phase = rand() * leaf.period
        drift.push(leaf)
      }
    }
  }
  function draw(leaf, u, strength, cycle = 0) {
    if (u <= 0 || u >= 1 || strength <= 0) return
    const { x, y, z, base, scale, colour, growing } = leaf
    const a = leaf.a + cycle * 2.4
    if (growing) {
      const bud = ease(0, 0.66, u)
      transform.rotation.set(-1.38 + bud * (1 + 0.35 * Math.cos(a)), a, 0.36 * Math.sin(a), 'YXZ')
      transform.scale
        .set(scale * bud * bud, scale * bud, scale * bud)
        .multiplyScalar(strength * (1 - ease(0.65, 1, u)))
      // 叶柄固定在宿主的真实枝梢上。
      stem.set(0, 0, 0.08 * transform.scale.z).applyQuaternion(transform.quaternion)
      transform.position.set(x, y, z).add(stem)
    } else {
      const f = Math.min(1, u / 0.83),
        flutter = a + f * (10 + 5 * leaf.gust)
      const px = x + f * 1.43 * leaf.gust + 0.31 * (Math.sin(flutter) - Math.sin(a))
      const pz = z + 0.44 * (Math.cos(flutter) - Math.cos(a)) + 0.26 * f * Math.sin(a)
      const floor = heightAt(px, pz)
      const ground = Math.abs(floor - base) < 0.6 ? floor : base
      const py = y - (y - ground) * f * (0.68 + 0.32 * f)
      // 以落点处的实际标高收尾，不让叶片穿进台阶或沿墙面爬上屋顶。
      if (floor > py + 0.42) return
      const contact = ease(0, 0.3, py - floor)
      transform.position.set(px, Math.max(floor, py) + 0.012, pz)
      transform.rotation.set(
        0.94 * Math.sin(flutter) * contact,
        a + f * 7,
        0.62 * Math.cos(flutter) * contact,
      )
      transform.scale.setScalar(scale * strength * ease(0, 0.08, u) * (1 - ease(0.9, 1, u)))
    }
    transform.updateMatrix()
    // 矩阵和颜色使用同一索引。前一片消失时，后一片不会瞬间变色。
    mesh.setColorAt(mesh.count, colour)
    mesh.setMatrixAt(mesh.count++, transform.matrix)
  }
  function update(eye, time, autumn, indoors) {
    mesh.count = 0
    let live = 0
    for (const leaf of burst) {
      const u = (time - leaf.start) / leaf.duration
      const strength = leaf.retire === undefined ? 1 : 1 - ease(0, 0.84, time - leaf.retire)
      if (u >= 1 || strength === 0) continue
      burst[live++] = leaf
      draw(leaf, u, strength)
    }
    burst.length = live
    if (autumn > 0 && !indoors) {
      refresh(eye)
      for (const leaf of drift) {
        const t = time + leaf.phase
        const distance = Math.hypot(leaf.x - eye.x, leaf.z - eye.z)
        draw(
          leaf,
          (t % leaf.period) / leaf.duration,
          autumn * (1 - ease(12, 21, distance)),
          Math.floor(t / leaf.period),
        )
      }
    }
    mesh.visible = mesh.count > 0 && !indoors
    if (mesh.visible) {
      mesh.instanceMatrix.needsUpdate = true
      mesh.instanceColor.needsUpdate = true
    }
    return !indoors && (live > 0 || (autumn > 0 && drift.length > 0))
  }
  function clear() {
    burst.length = 0
    mesh.visible = false
  }
  return { start, update, clear }
}
