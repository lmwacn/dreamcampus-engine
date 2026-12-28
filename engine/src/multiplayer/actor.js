import { createAvatar } from './avatar.js'
import { distance } from './motion.js'

// 先确定所有可见标签，再批量读取尺寸和移动，避免一帧触发多次布局。
// 同一方向有多人时优先保留发言者和近处玩家，过密的标签不飘到无关的人头上。
export function arrangeLabels(items, width, height) {
  for (const item of items) {
    if (item.viewport !== width) {
      item.width = item.tag.offsetWidth
      item.height = item.tag.offsetHeight
      item.viewport = width
    }
  }
  items.sort((a,b) => b.speaking - a.speaking || a.metres - b.metres)
  const placed = []
  for (const item of items) {
    const left = Math.max(5, Math.min(width - item.width - 5, item.x * width - item.width / 2))
    const right = left + item.width
    const start = item.y * height - item.height
    let top = Math.max(5, start)
    for (const box of placed) {
      if (right+4 <= box.left || left >= box.right+4 || top >= box.bottom+4) continue
      if (top+item.height+4 > box.top) top = box.top - item.height - 4
    }
    const hidden = top < 4 || start - top > 84
    item.tag.style.visibility = hidden ? 'hidden' : ''
    if (hidden) continue
    item.tag.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)'
    placed.push({left, right, top, bottom:top + item.height})
    placed.sort((a,b) => b.top - a.top)
  }
}

// 世界坐标投影到 HUD，字体大小不随透视剧烈变化。先剔除镜头外及远处的玩家，
// 再用各学校已有的空间索引检查视线，避免在门后、墙后显示文字。
export function createActor(T, scene, labels, identity, invalidate) {
  const avatar = createAvatar(T, identity.color)
  avatar.group.visible = false
  scene.add(avatar.group)
  const tag = document.createElement('div')
  tag.className = 'co-tag'
  tag.hidden = true
  tag.dataset.id = identity.id
  const nick = document.createElement('span'), bubble = document.createElement('div')
  nick.className = 'co-nick'
  nick.textContent = identity.name
  nick.style.setProperty('--player',identity.color)
  bubble.className = 'co-bubble'
  tag.append(bubble,nick)
  if (identity.name) labels.append(tag)

  const head = new T.Vector3(), point = new T.Vector3()
  const item = {tag, speaking:false}
  let height, timer
  function hide() {
    avatar.group.visible = false
    tag.hidden = true
  }
  function clearSpeech() {
    if (!item.speaking) return
    clearTimeout(timer)
    bubble.replaceChildren()
    item.viewport = null
    item.speaking = false
    invalidate()
  }
  return {
    hide, clearSpeech,
    rename(name) {
      if (nick.textContent === name) return
      nick.textContent = name
      item.viewport = null
    },
    update(pose, dt) {
      avatar.group.visible = true
      height = avatar.update(pose, dt)
      if (tag.dataset.action !== pose.action) tag.dataset.action = pose.action
    },
    project(camera, show, items, clearPath) {
      const position = avatar.group.position
      const metres = distance(camera.position,position)
      if (!show || !avatar.group.visible || !identity.name || metres > 35) {
        tag.hidden = true
        return
      }
      head.copy(position)
      head.y += height + .11
      point.copy(head).project(camera)
      if (point.z < -1 || point.z > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1 ||
          (clearPath && !clearPath(camera.position, head))) {
        tag.hidden = true
        return
      }
      tag.hidden = false
      tag.style.opacity = Math.min(1,(35-metres)/6)
      item.x = (point.x + 1) / 2
      item.y = (1 - point.y) / 2
      item.metres = metres
      items.push(item)
    },
    say(message) {
      const text = document.createElement('span')
      text.textContent = message
      bubble.replaceChildren(text)
      item.speaking = true
      item.viewport = null
      clearTimeout(timer)
      timer = setTimeout(clearSpeech,5500)
    },
    get animating() { return avatar.animating },
    dispose() { clearTimeout(timer); tag.remove(); avatar.dispose() },
  }
}
