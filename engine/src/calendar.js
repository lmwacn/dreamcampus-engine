import { daySeconds } from './timing.js'

const day = daySeconds * 1000
const hour = day / 24
const seasonKeys = ['spring', 'summer', 'autumn', 'winter']
const year = seasonKeys.length * day

// 从每天清晨六点起算。每项为距换季的校园小时数、目标天气。
// 雨前先阴，雨停后留出湿地时段。每次只在目标切换时启动既有的天气和树色渐变。
const forecast = {
  spring: [[0, 'sunny'], [4, 'cloudy'], [7, 'rain'], [9, 'after'], [12, 'sunny']],
  summer: [[0, 'sunny'], [10, 'cloudy'], [11.5, 'rain'], [13, 'after'], [16, 'sunny']],
  autumn: [[0, 'sunny'], [6, 'cloudy'], [9, 'sunny'], [18, 'cloudy']],
  winter: [[0, 'cloudy'], [4, 'snow'], [9, 'cloudy'], [14, 'sunny']],
}

// 联机以服务端 Unix 毫秒为同一纪元，独立版从学校的默认季节和时刻开始。
export function campusDate(ms) {
  if (!Number.isFinite(ms)) throw new RangeError('校园日历时间无效')
  const wrapped = ((ms % year) + year) % year
  const season = seasonKeys[Math.floor(wrapped / day)]
  const elapsed = (wrapped % day) / hour
  const [, condition] = forecast[season].findLast(([start]) => elapsed >= start)
  return { hour: (elapsed + 6) % 24, season, condition }
}

export function createCalendar(clock, { season, apply, automatic = clock.playing }) {
  const index = seasonKeys.indexOf(season)
  if (index < 0) throw new RangeError('未知起始季节 ' + season)
  let position = index * day + ((clock.hour + 18) % 24) * hour
  let target = campusDate(position)
  let last, epoch
  let sync = () => {}

  function suspend() {
    last = undefined
    clock.suspend()
  }
  function setServerTime(ms, now) {
    if (!Number.isSafeInteger(ms) || !Number.isFinite(now)) throw new RangeError('无效的校园同步时刻')
    epoch = ms - now
    if (automatic) suspend()
  }
  function select(enabled) {
    automatic = enabled
    clock.playing = enabled
    if (enabled) target = undefined
    suspend()
    sync()
  }
  function frame(now, active) {
    if (!active || !automatic || !clock.playing) {
      last = undefined
      return clock.frame(now, active)
    }
    // 本地暂停不补走。同校漫游恢复时直接对齐当前天色，不能补算每个停留过的天气。
    if (epoch !== undefined) position = epoch + now
    else if (last !== undefined) position += now - last
    const next = campusDate(position)
    const resuming = last === undefined
    if (resuming) {
      clock.set(next.hour)
      clock.playing = true
    }
    last = now
    const changed = clock.frame(now, true)
    if (next.season !== target?.season || next.condition !== target?.condition) {
      apply(next.season, next.condition)
      target = next
      return true
    }
    return changed || resuming
  }

  function bind(panel, onMode) {
    const doc = panel.ownerDocument, win = doc.defaultView
    const group = doc.createElement('div')
    group.className = 'campus-cycle'
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', '时间、季节与天气')
    for (const [mode, label, title] of [
      ['auto', '自动变化', '每 12 分钟一天，清晨 6 点换季，天气随季节变化'],
      ['fixed', '手动固定', '仅固定自己的时间、季节与天气'],
    ]) {
      const button = doc.createElement('button')
      button.type = 'button'
      button.dataset.cycleMode = mode
      button.textContent = label
      button.title = title
      button.onclick = () => {
        select(mode === 'auto')
        onMode(automatic)
      }
      group.append(button)
    }
    panel.prepend(group)
    sync = () => {
      for (const button of group.children)
        button.setAttribute('aria-pressed', String((button.dataset.cycleMode === 'auto') === automatic))
    }
    sync()
    const receive = event => setServerTime(event.detail, win.performance.now())
    win.addEventListener('campus:time', receive)
    return () => {
      win.removeEventListener('campus:time', receive)
      group.remove()
    }
  }
  return { suspend, frame, select, setServerTime, bind, get automatic() { return automatic } }
}
