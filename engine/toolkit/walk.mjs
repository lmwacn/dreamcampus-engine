import { Walker, resumeStop } from '../src/walker.js'

// 只巡检方案生成器明确承诺的门、楼梯和走道。不把室外任意两点之间的树误判为道路断开。
export function inspectPassages(campus, index) {
  const { terrain, roomForPlayer } = campus
  return index.objects.filter(b => b.kind === 'building').map(b => {
    const entry = { x: b.entrance.x, z: b.entrance.z + 1 }
    const player = new Walker({ terrain, spawn: entry, followFloor: true })
    const route = []
    function check(point, room) {
      const { x, z, foot, yaw, pitch, flying } = player
      const scene = roomForPlayer(player)
      const saved = { x, z, y:foot, yaw, pitch, flying, scene }
      if (Math.hypot(point.x - x, point.z - z) > .01 || scene !== room ||
          !resumeStop(player, saved, roomForPlayer))
        throw Error(b.source + ' · ' + b.id + ' 通行受阻或存档无法恢复，目标 ' +
          JSON.stringify(point) + '，实际 ' + JSON.stringify(saved))
    }
    function walk(point, room) {
      const dx = point.x - player.x, dz = point.z - player.z
      const d = Math.hypot(dx, dz)
      if (d > 1e-6) player.move(-dz / d, dx / d, d)
      player.y = player.foot + player.eye
      check(point, room)
    }
    const outside = b.site + '/outside'
    const corridor = b.entrance.z - 2.4
    const stop = (x, z, level) => {
      const point = {x,z}
      const room = level ? b.site + '/inside/' + b.id + '/' + level : outside
      walk(point,room)
      route.push({point,room})
    }
    stop(entry.x, entry.z)
    stop(entry.x, corridor, 1)
    for (let level = 1; level <= b.floors; level++) {
      if (level > 1) {
        const { x, endZ, returnX } = b.stairs
        stop(x, corridor, level - 1)
        stop(x, endZ - .95, level)
        stop(returnX, endZ - .95, level)
        stop(returnX, corridor, level)
      }
      const view = index.views.find(v => v.objectId === b.id && v.floor === level)
      stop(view.x, corridor, level)
      stop(view.x, view.z, level)
      stop(view.x, corridor, level)
    }
    for (const {point,room} of route.reverse()) walk(point,room)
    return { id: b.id, floors: b.floors, distance: +player.walkDistance.toFixed(2), checkpoints: route.length * 2 }
  })
}
