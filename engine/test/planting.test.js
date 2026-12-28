import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three'
import { createCampusCycle } from '@dreamcampus/engine/campus'
import { plantTrees } from '../src/planting.js'

test('标准落叶树保留实填高度与冠幅。更换栽植顺序不改变树形', () => {
  const first = [3, .33, 7, 5.3, 2.1], second = [-6.1, -.26, 1, 6.4, 2.6]
  const scene = new T.Scene()
  const a = plantTrees(T, scene, [first, second])
  const b = plantTrees(T, scene, [second, first])
  assert.deepEqual(a.crowns[0], b.crowns[1])
  assert.deepEqual(a.crowns[1], b.crowns[0])
  const [firstLeaves, secondLeaves] = scene.children.map(group => group.children[1].geometry.attributes.crownExposure)
  const firstCount = a.crowns[0][5].length
  assert.deepEqual(firstLeaves.array.slice(0, firstCount), secondLeaves.array.slice(-firstCount))
  for (const [x, y, z, h, r, tips] of a.crowns) {
    assert.ok(tips.length >= 80)
    const spread = Math.max(...tips.map(([tx,,tz]) => Math.hypot(tx - x, tz - z)))
    const peak = Math.max(...tips.map(([,ty]) => ty - y))
    assert.ok(spread > r * .75 && spread <= r)
    assert.ok(peak > h * .84 && peak <= h)
  }
  a.dispose()
  b.dispose()
  assert.equal(scene.children.length, 0)
})

test('冠心低枝遮光比高处外缘多，三片交叉叶共用一个字节，不改变枝干实例', () => {
  const scene = new T.Scene()
  const tree = plantTrees(T, scene, [[0,.1,5,6,2.4]])
  const [wood, leaves] = scene.children[0].children
  const exposure = leaves.geometry.attributes.crownExposure
  const [x,y,z,h,r,tips] = tree.crowns[0]
  assert.equal(wood.geometry.attributes.crownExposure, undefined)
  assert.ok(exposure.isInstancedBufferAttribute && exposure.normalized)
  assert.equal(exposure.array.byteLength, tips.length)
  assert.equal(exposure.meshPerAttribute, 3)
  assert.equal(exposure.count * exposure.meshPerAttribute, leaves.count)
  const inside = [], outside = []
  for (const [i, [u,v,w]] of tips.entries()) {
    const radius = Math.hypot(u-x,w-z)/r, height = (v-y)/h
    if (radius < .3 && height < .66) inside.push(exposure.getX(i))
    if (radius > .6 || height > .79) outside.push(exposure.getX(i))
  }
  const mean = group => group.reduce((sum,v) => sum + v, 0)/group.length
  assert.ok(inside.length > 10 && outside.length > 10)
  assert.ok(mean(outside) > mean(inside) + .12)
  tree.dispose()
})

test('树枝、叶片分两批绘制。切季时投影和枝叶同步，卸载释放树木和贴图', () => {
  const scene = new T.Scene()
  const cycle = createCampusCycle()
  for (const trees of [1, [null], [[1, 2, 3]], [[0, 0, 0, 6, 0]], [[1, 2, 3, NaN, 1]]]) {
    assert.throws(() => cycle.attach(T, scene, { trees }), /trees/)
    assert.equal(scene.children.length, 0)
  }
  const trees = [[3, 0, -1, 5, 2], [7, 0, 1, 7, 3]]
  const env = cycle.attach(T, scene, { trees, season: 'winter', condition: 'snow' })
  const grove = scene.getObjectByName('campus-trees')
  assert.equal(grove.children.length, 2)
  const [wood, leaves] = grove.children
  assert.ok(wood.isInstancedMesh && leaves.isInstancedMesh)
  assert.ok(wood.visible && wood.material.visible && !leaves.material.visible)
  const shader = type => ({ ...T.ShaderLib[type], uniforms: {} })
  const color = shader('lambert'), depth = shader('depth')
  leaves.material.onBeforeCompile(color)
  leaves.customDepthMaterial.onBeforeCompile(depth)
  assert.equal(color.uniforms.campusWind, depth.uniforms.campusWind)
  assert.equal(color.uniforms.campusShower, depth.uniforms.campusShower)
  assert.equal(color.uniforms.campusSnowLoad, depth.uniforms.campusSnowLoad)
  assert.equal(color.uniforms.campusSnowLoad.value, 1)
  assert.equal(color.uniforms.campusShower.value, 0)
  assert.match(color.fragmentShader, /indirectDiffuse \+= leafTransmission/)
  assert.match(color.vertexShader, /vCrownExposure = crownExposure/)
  assert.match(color.fragmentShader, /leafLayer\(diffuseColor.rgb,openLeaf,detail\)/)
  const footprint = color.fragmentShader.indexOf('leafResolution(fwidth(vMapUv)')
  assert.ok(footprint >= 0 && footprint < color.fragmentShader.indexOf('#include <alphatest_fragment>'))
  assert.doesNotMatch(depth.vertexShader + depth.fragmentShader, /leafTransmission|leafGlint|crownExposure/)
  assert.equal(color.uniforms.campusLeafCover, depth.uniforms.campusLeafCover)
  const camera = new T.PerspectiveCamera()
  env.transition('spring', 'sunny')
  for (let i = 0; i < 42; i++) env.update(camera, .1)
  assert.ok(color.uniforms.campusWind.value > 0)
  const partial = color.uniforms.campusLeafCover.value
  assert.ok(partial > 0 && partial < 1 && leaves.material.visible)
  env.transition('summer', 'rain')
  for (let i = 0; i < 84; i++) env.update(camera, .1)
  assert.ok(color.uniforms.campusLeafCover.value > partial)
  assert.equal(depth.uniforms.campusShower.value, 1)
  assert.equal(depth.uniforms.campusSnowLoad.value, 0)
  env.set('summer', 'sunny')
  assert.equal(color.uniforms.campusShower.value, 0)
  let disposed = 0
  const resources = [wood, leaves, wood.geometry, leaves.geometry, wood.material, leaves.material,
    leaves.material.map, leaves.customDepthMaterial]
  for (const resource of resources) resource.addEventListener('dispose', () => disposed++)
  env.dispose()
  assert.equal(disposed, resources.length)
  assert.equal(scene.children.length, 0)
})
