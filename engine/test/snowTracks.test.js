import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { createSnowTracks } from '../src/environment.js'

function setup() {
  const tracks = createSnowTracks(T)
  const shader = { fragmentShader: T.ShaderLib.standard.fragmentShader, uniforms: {} }
  tracks.bind(shader)
  const viewer = { x: 0, y: 1.65, z: 0, foot: 0, eye: 1.65, velocity: 0, yaw: 0, flying: false }
  const marks = () => shader.uniforms.campusSteps.value.slice(0, shader.uniforms.campusStepCount.value)
  return { tracks, viewer, marks, shader }
}

test('积雪只在实际步幅落点压出交替鞋印，静止、飞行与传送不画脚印', () => {
  const { tracks, viewer, marks, shader } = setup()
  assert.throws(() => tracks.bind(shader))
  tracks.update(viewer, 0.1, 1)
  tracks.update(viewer, 0.1, 1)
  assert.equal(marks().length, 0)
  for (let i = 0; i < 10; i++) {
    viewer.z -= 0.3
    tracks.update(viewer, 0.1, 1)
  }
  const prints = marks()
  assert.equal(prints.length, 4)
  for (let i = 0; i < prints.length; i++) {
    assert.ok(Math.abs(prints[i].y + (i + 1) * 0.701) < 0.00001)
    assert.equal(Math.sign(prints[i].w), i % 2 ? 1 : -1)
    assert.equal(Math.sign(prints[i].x), Math.sign(prints[i].w))
  }
  const box = shader.uniforms.campusTrackBounds.value
  assert.ok(box.x < -0.2 && box.z > 0.2 && box.y < -2.81 && box.w > -0.69)
  viewer.x = 80
  tracks.update(viewer, 0.1, 1)
  viewer.flying = true
  viewer.x++
  tracks.update(viewer, 0.1, 1)
  viewer.flying = false
  viewer.x++
  tracks.update(viewer, 0.1, 1)
  assert.equal(marks().length, 4)
  tracks.update(null, 1, 1)
  viewer.z += 0.95
  tracks.update(viewer, 0.1, 1)
  assert.equal(marks().length, 4)
  tracks.update(viewer, 0.1, 1, 2)
  assert.equal(marks().length, 0)
})

test('腾空时不留印，落地后双脚压雪，暂停不淡出，雪落与融化可清除', () => {
  const { tracks, viewer, marks } = setup()
  tracks.update(viewer, 0.1, 1)
  viewer.y += 0.4
  viewer.z -= 1
  tracks.update(viewer, 0.2, 1)
  assert.equal(marks().length, 0)
  viewer.y = viewer.eye
  tracks.update(viewer, 0.2, 1)
  assert.equal(marks().length, 2)
  tracks.update(viewer, 0, 1)
  assert.equal(marks()[1].w, 1)
  tracks.update(viewer, 28, 1)
  assert.ok(marks()[1].w > 0 && marks()[1].w < 0.5)
  tracks.update(viewer, 11, 1)
  assert.equal(marks().length, 0)
  for (let i = 0; i < 50; i++) {
    viewer.x += 0.42
    tracks.update(viewer, 0.12, 1)
  }
  assert.equal(marks().length, 18)
  tracks.update(viewer, 0.1, 0)
  assert.equal(marks().length, 0)
  assert.throws(() => tracks.update(viewer, NaN, 1))
})
