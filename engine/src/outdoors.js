// 简单室外场地可共用这一层。带后处理、多校区和室内曝光的项目单独使用 createCampusCycle。
import schema from '../school.schema.json' with { type: 'json' }
import { bindSurfaces } from './exterior.js'
import { readQuality, resumeQualityClock } from './quality.js'
import { createFlightDepth } from './depth.js'
import { createCampusCycle, createOutdoorLight, readCampusOptions, seasons, weatherNames } from './campus.js'

// 文件按原始 JSON 类型检查。链接的字符串转换会把 ["rain"] 误当成 "rain"。
export function validateSchoolEnvironment(school) {
  if (!school || typeof school !== 'object' || Array.isArray(school))
    throw new TypeError('school.json 须为对象')
  const { properties, required } = schema
  for (const key of Object.keys(school)) {
    if (!Object.hasOwn(properties, key)) throw new RangeError('school.json 未知字段 ' + key)
  }
  for (const key of required) {
    if (!Object.hasOwn(school, key)) throw new RangeError('school.json 缺少字段 ' + key)
  }
  if (Object.hasOwn(school, '$schema') && typeof school.$schema !== 'string')
    throw new RangeError('$schema 须为字符串')
  if (Object.hasOwn(school, 'name') && (typeof school.name !== 'string' || !school.name.trim()))
    throw new RangeError('name 须为非空校名')
  const { latitude, hour } = properties
  if (!Number.isFinite(school.latitude) || school.latitude < latitude.minimum || school.latitude > latitude.maximum)
    throw new RangeError('latitude 须为 −90 至 90 度')
  if (!Number.isFinite(school.north)) throw new RangeError('north 须为有限的角度')
  if (!Number.isFinite(school.hour) || school.hour < hour.minimum || school.hour >= hour.exclusiveMaximum)
    throw new RangeError('起始 hour 应在 0 至 24 之间，不含 24')
  for (const key of ['east', 'season', 'condition']) {
    const value = school[key]
    const choices = properties[key].enum
    if (Object.hasOwn(school, key) && !choices.includes(value)) {
      const actual = typeof value === 'string' ? value : JSON.stringify(value)
      throw new RangeError(key + '=' + actual + ' 无效，可选 ' + choices.join('、'))
    }
  }
}

// 浏览器使用原生滑条、按钮和下拉框。传入已有容器，不往宿主页面注入布局或样式。
export function mountOutdoors(T, scene, { school, texture, panel, site, lighting, invalidate, update, renderer }) {
  validateSchoolEnvironment(school)
  const doc = panel.ownerDocument
  const win = doc.defaultView
  const options = readCampusOptions(win.location.search)
  const liveGlass = !!renderer && readQuality(win.location.search) === 'high' && !win.matchMedia('(pointer:coarse)').matches
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)')
  const get = id => {
    const element = panel.querySelector('#' + id)
    if (!element) throw new Error('校园环境控件缺少 #' + id)
    return element
  }
  const minute = get('minute'), readout = get('readout'), play = get('cycle')
  const seasonMenu = get('season'), weatherMenu = get('weather'), phase = get('phase')
  let season = options.season ?? school.season
  let condition = options.condition ?? school.condition
  const cycle = createCampusCycle(school)
  const { clock } = cycle
  cycle.start({ hour: options.hour, reduced: reduced.matches })
  resumeQualityClock(clock, win)
  const light = createOutdoorLight(T, scene, clock, texture, lighting)
  const { surfaces = {}, ...grounds } = site ?? {}
  let finish, env, updateDepth
  try {
    finish = bindSurfaces(surfaces, light.sky.material.uniforms, { T, clock, liveGlass })
    env = cycle.attach(T, scene, { ...grounds, season, condition })
    // 场地配置中的乔木由 attach 实际创建，净空网格必须包含树冠。
    updateDepth = createFlightDepth(T, scene, { walking: true })
  } catch (error) {
    env?.dispose()
    finish?.dispose()
    light.dispose()
    throw error
  }
  const abort = new AbortController()
  const on = (target, type, fn) => target.addEventListener(type, fn, { signal: abort.signal })
  if (liveGlass) on(renderer.domElement, 'webglcontextrestored', () => {
    finish.reset()
    invalidate()
  })
  const release = cycle.bindVisibility(doc)

  function sync() {
    readout.textContent = clock.text
    minute.value = Math.round(clock.hour * 60) % 1440
    minute.setAttribute('aria-valuetext', clock.text)
    play.setAttribute('aria-pressed', String(clock.playing))
    phase.textContent = clock.phase
  }
  on(minute, 'input', () => {
    clock.set(minute.valueAsNumber / 60)
    sync()
    invalidate()
  })
  on(play, 'click', () => {
    clock.playing = !clock.playing
    sync()
    invalidate()
  })
  for (const [menu, entries, initial] of [[seasonMenu, seasons, season], [weatherMenu, weatherNames, condition]]) {
    menu.replaceChildren()
    for (const [value, label] of Object.entries(entries)) menu.add(new win.Option(label, value))
    menu.value = initial
    on(menu, 'change', () => {
      season = seasonMenu.value
      condition = weatherMenu.value
      if (reduced.matches) env.set(season, condition)
      else env.transition(season, condition)
      invalidate()
    })
  }
  const releaseMotion = cycle.bindMotionPreference(reduced, (paused) => {
    if (paused) {
      clock.finish()
      env.set(season, condition)
    }
    cycle.suspend()
    sync()
    invalidate()
  })
  sync()
  return {
    cycle, light, env,
    // 每帧先调用 cycle.frame，再更新相机，最后决定是否需要绘制。
    prepare(camera, now, dirty, flying = false, closeActor = false) {
      if (doc.hidden) return false
      const fps = clock.moving || !reduced.matches ? 20 : 0
      const elapsed = cycle.renderStep(now, { fps, force: dirty })
      if (elapsed === null) return false
      const step = reduced.matches ? 0 : elapsed
      env.update(camera, step)
      updateDepth(camera, flying, env.climate, closeActor)
      light.update(step, season, env.climate, camera.position?.y)
      finish.update(env.climate)
      update?.(clock, env.climate)
      if (liveGlass) finish.capture(renderer, scene, camera, env.climate)
      if (readout.textContent !== clock.text || phase.textContent !== clock.phase) sync()
      return true
    },
    dispose() {
      abort.abort()
      releaseMotion()
      release()
      env.dispose()
      finish.dispose()
      light.dispose()
    },
  }
}
