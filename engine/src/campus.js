// 学校只提供当地纬度、朝向、启动时刻和场地数据。三维引擎由宿主传入。
// 定时器、太阳和场景按实例分开，允许同一页同时预览多所学校。
import { createEnvironment, seasons, weatherNames } from './environment.js'
import { createSkyClock } from './sky.js'
import { createFrameTimer, createRenderTimer } from './timing.js'
import { createCalendar } from './calendar.js'

export { seasons, weatherNames }
export { daySeconds } from './timing.js'
export { createSkyDome } from './sky.js'
export { createOutdoorLight } from './daylight.js'

export const periods = Object.freeze([
  ['dawn', '清晨', '07:24'],
  ['day', '午后', '14:30'],
  ['dusk', '黄昏', '18:12'],
  ['night', '夜晚', '21:00'],
].map(([key, label, time]) => Object.freeze({ key, label, time, hour: parseHour(time) })))

function parseHour(text) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) throw new RangeError('时刻须为 HH:MM 或已知时段')
  return Number(text.slice(0, 2)) + Number(text.slice(3)) / 60
}

// 旧学校里的 weather=rain 和 sky=rain 可能指雨后。公共链接单独使用 condition。
// 未指定的项留给学校的原始机位，不强行覆盖为晴天、夏天或中午。
export function readCampusOptions(search) {
  const params = new URLSearchParams(search)
  const options = {}
  for (const [param, values] of [['season', seasons], ['condition', weatherNames]]) {
    if (!params.has(param)) continue
    const value = params.get(param)
    if (!Object.hasOwn(values, value)) throw new RangeError('未知环境参数 ' + param + '=' + value)
    options[param] = value
  }
  if (params.has('time')) {
    const value = params.get('time')
    const preset = periods.find((p) => p.key === value)
    options.hour = preset?.hour ?? parseHour(value)
  }
  return options
}

export function createCampusCycle({ latitude, north, east, hour, maxStep } = {}) {
  const clock = createSkyClock({ latitude, north, east, hour })
  const movement = createFrameTimer(maxStep)
  const render = createRenderTimer()
  let page, calendar, syncMotion
  function suspend() {
    if (calendar) calendar.suspend()
    else clock.suspend()
    movement.suspend()
    render.suspend()
  }
  return {
    clock,
    suspend,
    bindCalendar(panel, { onMode, ...options }) {
      if (calendar) throw new Error('该时钟已绑定校园日历')
      const current = createCalendar(clock, options)
      const unbind = current.bind(panel, onMode)
      calendar = current
      return () => {
        if (calendar !== current) return
        unbind()
        calendar = undefined
      }
    },
    fixClimate() {
      calendar?.select(false)
    },
    get automatic() {
      return calendar?.automatic ?? false
    },
    renderStep: render.step,
    // 启动时传入链接时刻会定格。普通入口的初始时刻在构造参数里设置。
    start({ hour: pinned, fixed = false, reduced = false } = {}) {
      if (pinned !== undefined) clock.set(pinned)
      clock.playing = pinned === undefined && !fixed && !reduced
      suspend()
    },
    // 有的宿主先改变媒体查询结果，稍后才派发 change。用已有帧补查一次，
    // 防止季节渐变停在半途，时钟却一直要求重绘。仅在偏好切换时响应，保留手动播放。
    bindMotionPreference(media, change) {
      if (syncMotion) throw new Error('该时钟已绑定动态偏好，请先解绑')
      let last = media.matches
      function sync() {
        const reduced = media.matches
        if (reduced === last) return
        last = reduced
        change(reduced)
      }
      media.addEventListener('change', sync)
      syncMotion = sync
      return () => {
        if (syncMotion !== sync) return
        media.removeEventListener('change', sync)
        syncMotion = undefined
      }
    },
    bindVisibility(doc) {
      if (page) throw new Error('该时钟已绑定页面，请先解绑')
      doc.addEventListener('visibilitychange', suspend)
      page = doc
      suspend()
      let watching = true
      return () => {
        if (!watching) return
        watching = false
        doc.removeEventListener('visibilitychange', suspend)
        page = undefined
        suspend()
      }
    },
    // 地图通常同时暂停两项。打开时间面板可停走路、继续预览天色。
    frame(now, { active = true, time = active, motion = active } = {}) {
      syncMotion?.()
      const visible = !page?.hidden
      if (!visible || (!motion && !time)) render.suspend()
      const dt = movement.step(now, visible && motion)
      const changed = (calendar ?? clock).frame(now, visible && time)
      return { dt, changed }
    },
    // 多校区可各自挂接场景，只推进当前场景的天气。宿主分别调用 env.dispose()。
    attach(T, scene, { season = 'summer', condition = 'sunny', ...site } = {}) {
      if (!Object.hasOwn(seasons, season) || !Object.hasOwn(weatherNames, condition))
        throw new RangeError('未知季节或天气 ' + season + '/' + condition)
      const env = createEnvironment(T, scene, { ...site, skyClock: clock })
      env.set(season, condition)
      return env
    },
  }
}
