import { layout, rise, steps } from './plan.js'

const ivory = 0xece6d9, timber = 0xc18b50

// 教室面向 −Z 的黑板，课桌两侧留过道，中央通道和正门对齐。
function classroom({ box, solid, block, label, light, shade, rod }, b, y, floor, finishes, room) {
  const { white, slate, enamel, oak, desk, backrest } = finishes
  const { left, back, start, partition, classroomX: cx, stage } = layout(b)
  const span = partition - left, h = rise - .16
  solid(partition, y + h / 2, (back + start) / 2 + .1, .16, h, start - back - .2, white)
  for (const side of [-1, 1]) {
    // 左侧隔墙在砖墙中心收口，不能把白色端面一直伸到外立面。
    const length = span / 2 - 1.2 - (side < 0 ? .1 : 0)
    solid(cx + side * (1.2 + length / 2), y + h / 2, start, length, h, .16, white)
    box(cx + side * 1.2, y + 1.32, start, .12, 2.64, .22, enamel)
  }
  solid(cx, y + 3.04, start, 2.4, .8, .16, white)
  box(cx, y + 2.64, start, 2.52, .14, .22, enamel)
  label(floor + '01', cx, y + 3.05, start + .09, .67, .27, '#1e5144')
  // 黑板直接挂在实体墙上，前排讲台与行走查询共用标高。
  solid(cx, y + 1.72, back + .1, 7.8, 3.44, .2, white)
  // 墙裙从讲台上沿起，底部由踢脚线收口。
  box(cx, y + (stage.height + 1.02) / 2, back + .214, span - .56, 1.02 - stage.height, .028, 0xb0c4b3)
  box(cx, y + .08, back + .238, span - .56, .16, .03, slate)
  box(cx, y + 1.015, back + .244, span - .56, .038, .038, enamel)
  box(cx, y + 1.88, back + .29, 5.68, 1.58, .12, 0x8a6c47)
  for (const side of [-1, 1]) box(cx + side * 1.406, y + 1.88, back + .36, 2.79, 1.50, .026, 0x1b504a)
  box(cx, y + 1.09, back + .389, 5.78, .056, .2, white)
  box(cx + 2.2, y + 1.159, back + .41, .19, .08, .09, 0x993e32)
  label('好好学习　天天向上', cx, y + 3.02, back + .218, 4.15, .4, '#bd3624')
  label('勾股定理', cx - 1.8, y + 2.28, back + .38, 1.14, .25, '#f1efe0', .23)
  label('a² + b² = c²', cx - 1.45, y + 1.8, back + .38, 2.1, .22, '#f1efe0', .57)
  const triangle = [[.88, 2.32], [.88, 1.49], [2.12, 1.49]]
  for (const [i, [x, h]] of triangle.entries()) {
    const [u, v] = triangle[(i + 1) % 3]
    rod(cx + x, y + h, back + .38, cx + u, y + v, back + .38, .011, ivory)
  }
  const top = y + stage.height
  box(cx, top - stage.height / 2, stage.z, stage.width, stage.height, stage.depth, 0xae8764)
  block(cx, top - stage.height / 2, stage.z, stage.width, stage.height, stage.depth, false)
  box(cx, top - .028, stage.z + stage.depth / 2, stage.width, .05, .049, 0x745335)
  solid(cx, top + .51, back + 2, 1.56, 1.02, .64, oak)
  box(cx, top + 1.04, back + 2, 1.73, .08, .78, 0x704129)
  box(cx, top + .52, back + 2.334, 1.24, .68, .03, 0xa26f45)
  shade(cx, top, back + 2, 2.65, 1.53)
  const rows = Math.min(6, Math.floor((start - back - 3.6) / 1.35))
  const cols = Math.min(4, Math.floor((span / 2 - 1) / 1.75))
  for (const side of [-1, 1]) {
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        const x = cx + side * (1.76 + j * 1.68), z = back + 3.8 + i * 1.35
        box(x, y + .76, z, 1.38, .065, .56, desk)
        box(x, y + .63, z, 1.28, .18, .43, oak)
        box(x, y + .43, z + .58, 1.25, .06, .31, oak)
        box(x, y + .74, z + .715, 1.23, .16, .042, backrest)
        if ((i + j + floor + side) % 3 === 0) {
          box(x + .29, y + .815, z, .22, .043, .30, 0xdad9cd)
          box(x + .29, y + .841, z, .23, .01, .31, 0x508295)
        }
        shade(x, y, z + .2, 2.1, 1.69)
        for (const sign of [-1, 1]) {
          box(x + sign * .52, y + .55, z + .742, .036, .51, .03, slate)
          box(x + sign * .56, y + .305, z, .05, .61, .36, slate)
          box(x + sign * .52, y + .21, z + .58, .05, .42, .24, slate)
        }
        block(x, y + .41, z + .24, 1.38, .82, 1.04)
      }
    }
    for (let n = 0; n < 3; n++) {
      const x = cx + side * span / 4, z = back + (start - back) * (n + .5) / 3
      box(x, y + 3.36, z, 1.92, .16, .23, slate)
      const length = 1.78, level = 3.26
      box(x, y + level, z, length, .05, .19, light)
      if (floor === 1) room.lamps.push([x - length/2, z, x + length/2, z, level])
    }
  }
}

// 首层从正面进楼，向右沿 −Z 上楼。高层可沿梯井左侧的回廊返回起步平台。
export function buildSchoolhouse(kit, b) {
  const { x, z, width, depth, floors } = b
  const { left, right, back, front, start, end, stairLeft, stairX, classroomX, partition } = layout(b)
  const room = { minX: left + .2, maxX: partition, minZ: back + .2, maxZ: start, windows: [], lamps: [] }
  const { box, block, solid, rod, label, wall, glass, light, material } = kit
  // 连续楼板不磨亮拼接线。窗台与踏步只在外露棱边处改变明暗，碰撞和投影保持原形。
  const floorStone = material(ivory, 'tile'), edgeStone = material(ivory, 'tile', true)
  const white = material(ivory, 'concrete')
  const slate = material(0x344850, 'metal', true), enamel = material(0x72918a, 'metal', true)
  const finishes = {
    white, slate, enamel, oak: material(timber, 'wood', true),
    desk: material(0xe2b574, 'wood', true), backrest: material(0xb47d4c, 'wood', true),
  }

  function slab(x1, x2, z1, z2, y) {
    const center = [(x1 + x2) / 2, y - .08, (z1 + z2) / 2, x2 - x1, .16, z2 - z1]
    kit.receive?.(room)
    box(...center, floorStone)
    kit.receive?.()
    block(...center, false)
  }

  function windows(a, b, y, z) {
    const n = Math.max(1, Math.round((b - a) / 3)), w = (b - a) / n
    block((a + b) / 2, y + 1.72, z, b - a, 3.44, .2)
    box((a + b) / 2, y + .47, z, b - a, .94, .2, wall)
    box((a + b) / 2, y + 3.14, z, b - a, .6, .2, wall)
    box((a + b) / 2, y + .93, z, b - a, .1, .45, edgeStone)
    box((a + b) / 2, y + 2.86, z, b - a, .095, .36, white)
    for (let i = 0; i < n; i++) {
      const cx = a + (i + .5) * w
      const clear = w - .36, mid = 1.89, height = 1.9
      box(cx, y + mid, z, clear, height, .034, glass)
      // 同一层板型只记一次。黑板两侧按实际玻璃净宽开口，隔墙外的梯井采光不进教室。
      if (y === 0 && z < room.minZ) {
        const x1 = Math.max(room.minX, cx - clear/2), x2 = Math.min(room.maxX, cx + clear/2)
        if (x1 < x2) room.windows.push([x1, z, x2, z, mid - height/2, mid + height/2])
      }
      box(cx, y + 2.34, z, w - .36, .056, .12, slate)
      for (const side of [-1, 1]) {
        box(cx + side * (w / 2 - .09), y + 1.89, z, .18, 1.9, .21, white)
        box(cx + side * (w - .36) / 6, y + 1.9, z, .055, 1.89, .12, slate)
      }
    }
  }

  const height = floors * rise, ceiling = height - .16
  slab(left - .08, right + .08, back - .08, front + .08, 0)
  slab(left - .23, right + .23, back - .23, front + .23, height)
  box(x, height + .15, z, width + .16, .3, depth + .16, slate)
  box(x, height + .32, z, width + .38, .06, depth + .38, white)
  for (const side of [-1, 1]) {
    solid(x + side * (width / 2 - .1), ceiling / 2, z, .2, ceiling, depth - .4, wall)
    box(x + side * 2.19, height / 2, front + .08, .58, height, .33, white)
    box(x + side * 2.19, .42, front + .09, .68, .84, .44, slate)
    box(x + side * (width / 4 + 1.2), .16, front + .0425, width / 2 - 2.4, .32, .085, slate)
    // 门洞中央保留 2.4 米净宽。两侧玻璃窗、窗框和窗台共同限定入口。
    const sx = x + side * 1.556
    solid(sx, 1.35, front - .1, .68, 2.7, .06, glass)
    for (const col of [1.2, 1.868]) box(x + side * col, 1.38, front - .08, .095, 2.76, .24, slate)
    for (const h of [.18, 1.03, 2.65]) box(sx, h, front - .08, .69, .095, .2, slate)
  }
  solid(x, 3.17, front - .1, 3.8, .54, .2, wall)
  solid(x, 2.92, front + .7, 5.5, .2, 1.76, slate)
  box(x, 3.04, front + .7, 5.68, .04, 1.82, white)
  box(x, 2.802, front + .75, 3.2, .035, .08, light)
  box(x, 2.994, front + 1.6, 4.32, .58, .09, 0x24554c)
  label(b.name, x, 2.994, front + 1.653, Math.min(3.92, .77 * Array.from(b.name).length), .48, '#fff4df')
  box(x, 2.662, front - .07, 2.36, .18, .22, slate)
  box(x, .107, start + .09, 2.55, .215, .045, slate)
  box(x + .22, 1.59, start + .11, 1.96, 1.15, .055, enamel)
  box(x + .22, 1.59, start + .15, 1.8, 1, .04, 0x224c47)
  label('校园公告', x + .22, 1.93, start + .18, .88, .19, '#fff4df')
  for (const side of [-1, 0, 1]) box(x + .22 + .49 * side, 1.46, start + .18, .34, .47, .017, white)

  for (let i = 0; i < floors; i++) {
    const y = i * rise
    windows(left, classroomX - 3.9, y, back + .1)
    windows(classroomX + 3.9, right, y, back + .1)
    windows(left, x - 1.9, y, front - .1)
    windows(x + 1.9, right, y, front - .1)
    if (i > 0) {
      windows(x - 1.9, x + 1.9, y, front - .1)
      slab(left - .08, stairLeft, back - .08, front + .08, y)
      slab(stairLeft, right + .08, back - .08, end, y)
      slab(stairLeft, right + .08, start, front + .08, y)
    }
    kit.receive?.(room)
    classroom(kit, b, y, i + 1, finishes, room)
    kit.receive?.()
    // 楼梯井按层砌到板底，侧壁与楼板在梯井口拼接。
    if (floors > 1) solid(stairLeft - .08, y + (rise - .16) / 2, (start + end) / 2, .16, rise - .16, start - end, white)
    if (i === floors - 1) break
    const tread = (start - end) / steps, step = rise / steps
    for (let j = 0; j < steps; j++) {
      const cy = y + (j + 1) * step, cz = start - (j + .5) * tread
      const riser = [stairX, cy - step / 2, cz, 2.4, step, tread]
      box(...riser, edgeStone)
      block(...riser, false)
      box(stairX, cy + .004, cz + tread / 2 - .03, 2.37, .008, .052, slate)
    }
    for (const side of [-1, 1]) {
      const x = stairX + side * 1.12
      rod(x, y + .97, start, x, y + rise + .97, end, .035, timber)
    }
  }
  if (floors > 1) {
    solid(stairX, rise / 2 - .08, end - .08, 2.4, rise - .16, .16, enamel)
    solid(stairX, ceiling - (rise - .16) / 2, start - .08, 2.4, rise - .16, .16, enamel)
  }
}
