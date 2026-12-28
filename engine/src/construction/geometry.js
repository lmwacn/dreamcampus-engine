import { buildSchoolhouse } from './building.js'

// 构建检查与实机共用同一套放样，包含楼层循环和局部坐标计算。
export function drawGround({ box, lawn }, { minX, maxX, minZ, maxZ }) {
  box((minX + maxX) / 2, -.135, (minZ + maxZ) / 2, maxX - minX + 240, .2, maxZ - minZ + 240, lawn)
}

export function drawStructure(kit, item) {
  const { box, rod, light, paving } = kit
  const { x, z, width, depth } = item
  switch (item.kind) {
    case 'building':
      buildSchoolhouse(kit, item)
      break
    case 'road':
      box(x, -.055, z, width, .09, depth, paving)
      break
    case 'lamp':
      rod(x, 0, z, x, 3.25, z, .068, 0x3c504e)
      rod(x, -.04, z, x, .42, z, .153, 0x334748)
      box(x, 3.44, z, .4, .32, .4, light)
      for (const y of [3.24, 3.64]) box(x, y, z, .62, .08, .62, 0x334748)
      kit.shade(x, -.035, z, 1.1, 1.1)
      break
    case 'bench':
      for (const side of [-1, 1]) {
        box(x + side * .77, .19, z, .1, .46, .52, 0x344850)
        box(x + side * .77, .63, z - .29, .075, .54, .075, 0x344850)
      }
      for (const n of [-1, 0, 1]) {
        box(x, .44, z + n * .17, width, .07, .15, 0xb57846)
        box(x, .75 + n * .12, z - .22, width, .1, .06, 0xb57846)
      }
      kit.shade(x, -.035, z, 3.2, 1.48)
      break
  }
}
