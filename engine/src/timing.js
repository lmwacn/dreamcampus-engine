// 浏览器时间戳以毫秒计。用整段经过的时间求时刻，不累计四舍五入的分钟或受限的物理步长。
export const daySeconds = 12 * 60
const rad = Math.PI / 180
const wrapHour = (h) => ((h % 24) + 24) % 24
function smooth(a, b, x) {
  const u = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}
function timeValue(value) {
  if (!Number.isFinite(value)) throw new RangeError('时刻须为有限数值')
  return wrapHour(value)
}

// 给地平线附近的日出、日落多留一点时间。采样实际纬度与赤纬，
// 让冬天的黄昏与夏天的黄昏各自在对应时段放慢，帧率不影响结果。
function solarTravel(start, target, lat, dec) {
  const delta = wrapHour(target - start)
  if (!delta) return null
  const steps = Math.ceil(delta * 16)
  const costs = new Float64Array(steps + 1)
  const base = Math.sin(lat) * Math.sin(dec)
  const radius = Math.cos(lat) * Math.cos(dec)
  for (let i = 1; i <= steps; i++) {
    const h = start + (delta * (i - 0.5)) / steps
    const y = base + radius * Math.cos((h - 12) * 15 * rad)
    costs[i] = costs[i - 1] + 1 + 2.8 * (1 - smooth(0.03, 0.32, Math.abs(y)))
  }
  const duration = Math.min(11, 3.6 + 0.4 * delta)
  return {
    t: 0,
    duration,
    sample(t) {
      if (t >= duration) return target
      const cost = costs[steps] * smooth(0, duration, t)
      let lo = 0,
        hi = steps
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (costs[mid] <= cost) lo = mid
        else hi = mid
      }
      const f = (cost - costs[lo]) / (costs[hi] - costs[lo])
      return wrapHour(start + (delta * (lo + f)) / steps)
    },
  }
}

// 只读取调用方传来的单调时间。隐藏页面、打开地图或中断渲染时挂起，
// 恢复后的第一帧重新定起点，预设过渡保留原有进度。
export function createDayClock(hour = 12) {
  let current = timeValue(hour)
  let auto = true
  let travel
  let anchor
  function suspend() {
    anchor = undefined
  }
  function stop() {
    auto = false
    travel = undefined
    suspend()
  }
  return {
    get hour() {
      return current
    },
    get text() {
      const minutes = Math.round(current * 60) % 1440
      return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
    },
    get moving() {
      return auto || !!travel
    },
    get playing() {
      return auto
    },
    set playing(value) {
      if (auto === !!value && !travel) return
      stop()
      auto = !!value
    },
    set(value) {
      current = timeValue(value)
      stop()
    },
    seek(value, latitude, declination) {
      const target = timeValue(value)
      if (!Number.isFinite(latitude) || !Number.isFinite(declination))
        throw new RangeError('时段过渡需要有限的纬度和太阳赤纬')
      stop()
      travel = solarTravel(current, target, latitude, declination)
    },
    finish() {
      if (travel) current = travel.sample(travel.duration)
      stop()
    },
    suspend,
    frame(now, active = true) {
      if (!Number.isFinite(now)) throw new RangeError('帧时间戳须为有限数值')
      if (!active || (!auto && !travel)) {
        suspend()
        return false
      }
      if (!anchor) {
        anchor = { now, last: now, hour: current, progress: travel?.t ?? 0 }
        return false
      }
      if (now < anchor.last) throw new RangeError('计时基准已变化，请先挂起再恢复')
      anchor.last = now
      const elapsed = (now - anchor.now) / 1000
      const before = current
      if (travel) {
        travel.t = anchor.progress + elapsed
        current = travel.sample(travel.t)
        if (travel.t >= travel.duration) stop()
      } else {
        current = wrapHour(anchor.hour + ((elapsed % daySeconds) * 24) / daySeconds)
      }
      return before !== current
    },
  }
}

// 动作步长和校园时刻各自读取同一帧时间戳。卡顿后舍去多余步长，避免穿墙。
// 恢复后的首帧只重新定位计时起点，不把隐藏期间的时间用于走路或碰撞。
export function createFrameTimer(maxStep = 0.12) {
  if (!Number.isFinite(maxStep) || maxStep <= 0) throw new RangeError('最大帧步长须为正的有限秒数')
  let last
  function suspend() {
    last = undefined
  }
  return {
    suspend,
    step(now, active = true) {
      if (!Number.isFinite(now)) throw new RangeError('帧时间戳须为有限数值')
      if (!active) {
        suspend()
        return 0
      }
      if (last !== undefined && now < last) throw new RangeError('计时基准已变化，请先挂起再恢复')
      const dt = last === undefined ? 0 : Math.min(maxStep, (now - last) / 1000)
      last = now
      return dt
    },
  }
}

// 屏幕刷新与天色走时独立。按目标时刻排下一帧，保留 60/90/144 Hz 屏幕取整时的余量。
// null 表示无需重画。首帧、恢复和静帧重绘返回 0，输入和转身可立即绘制。
export function createRenderTimer() {
  let last, next, rate
  function suspend() {
    last = next = rate = undefined
  }
  return {
    suspend,
    step(now, { fps = 20, force = false } = {}) {
      if (!Number.isFinite(now)) throw new RangeError('绘制时间戳须为有限数值')
      if (!Number.isFinite(fps) || fps < 0) throw new RangeError('刷新率须为非负有限数值')
      if (!fps) {
        suspend()
        return force ? 0 : null
      }
      if (last !== undefined && now < last) throw new RangeError('绘制时间基准已变化，请先挂起再恢复')
      // 浏览器可能以 0.1 或 1 毫秒为单位量化帧时间戳。
      const period = 1000 / fps
      const due = rate === fps ? next : now
      const early = now + Math.min(1, period / 4) < due
      if (early && !force) return null
      const elapsed = last === undefined ? 0 : Math.min(.3, (now - last) / 1000)
      last = now
      rate = fps
      // 交互提前重绘或错过多帧时从当前帧重新排期，不重复补画。
      next = (early || now - due >= period ? now : due) + period
      return elapsed
    },
  }
}
