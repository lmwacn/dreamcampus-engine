import { createSamples } from './acousticsSamples.js'

const unit = (n) => Math.max(0, Math.min(1, n))
const tau = 2 * Math.PI

// 键盘步频与视线起伏一致。自动导览直接移动脚面，没有起伏时由真实位移推算。
export function shoeMotion(hit) {
  let actor, x, z, foot, step, height, phase, left, right
  let side = -1
  function reset() {
    actor = null
    phase = 0.62
    left = right = height = 0
    side = -1
  }
  function update(p, dt, scene) {
    if (!p || p.flying || scene.seated) return reset()
    const moved = Math.hypot(p.x - x, p.z - z)
    if (p !== actor) {
      reset()
      // 穿门时坐标原点和玩家实例一起切换。只继承鞋印系统实际带过来的水和下一只脚。
      const carried = scene.soleState
      if (carried) {
        const { soles, next, phase: progress } = carried
        if (![0, 1].includes(next) || soles?.length !== 2 ||
          ![soles[0], soles[1], progress].every(v => Number.isFinite(v) && v >= 0 && v <= 1))
          throw new RangeError('跨场景的鞋底湿度、左右脚和步相必须有效')
        left = soles[0]
        right = soles[1]
        side = next ? 1 : -1
        phase = progress
      }
    } else if (moved > 1.55 || Math.abs(p.foot - foot) > 0.75 || p.step < step) reset()
    if (actor) {
      const indoors = scene.space === 'hall' || scene.space === 'room'
      const covered = indoors || scene.sheltered || scene.surface === 'mat'
      const snow = covered ? 0 : scene.climate.snow
      const surface = snow > 0.55 ? 'snow' : scene.surface
      // 天气切到干地时鞋印系统同步清水，原地停留也要清掉双脚余水，但不打断步相。
      const dry = scene.climate.wet <= .02 ? 0 : Math.exp(-dt * 0.09)
      left *= dry
      right *= dry
      function contact(force, delay = 0) {
        const water = covered ? (side < 0 ? left : right) : scene.climate.wet * (1 - snow)
        const carried = water * (!covered ? 1 : surface === 'mat' ? 0.28 : 0.64)
        hit(surface, side, force, covered ? carried * 0.46 : water, delay)
        if (side < 0) left = carried
        else right = carried
        side = -side
      }
      const above = p.y - p.foot - p.eye
      if (above > 0.015 || p.velocity > 0) {
        height = Math.max(height, above)
      } else if (height > 0.09) {
        // 两脚落地稍有先后，轻微台阶落差不触发跳落。
        contact(1 + 0.26 * unit(height))
        contact(0.81, 0.032)
        phase = height = 0
      } else {
        height = 0
        if (moved > 0.0001 && dt > 0) {
          const pace = p.step > step ? (p.step - step) / tau : Math.min(moved / 0.72, dt * 2.6)
          phase += Math.min(moved / 0.48, pace)
          if (phase >= 1) {
            contact(0.5 + 0.62 * unit(pace / (dt * 2.8)))
            phase %= 1
          }
        }
      }
    }
    actor = p
    x = p.x
    z = p.z
    step = p.step
    foot = p.foot
  }
  return { update, reset }
}

// yaw 为零朝 -Z，右侧为 +X。靠近声源时放宽范围，经过中心不会猛地左右跳转。
export function relative(p, source) {
  if (Number.isFinite(source)) return { level: unit(source), pan: 0 }
  if (!source) return { level: 0, pan: 0 }
  const { radius, x, z } = source
  if (!(radius > 0 && Number.isFinite(radius + x + z))) throw new RangeError('声源需要有效坐标和正半径')
  const dx = x - p.x, dz = z - p.z
  const d = Math.hypot(dx, dz)
  const side = Math.cos(p.yaw) * dx + Math.sin(p.yaw) * dz
  return {
    level: unit(3 - d / radius) / (1 + (d / radius) ** 2),
    pan: 0.81 * side / Math.hypot(d, 5),
  }
}

export function createSoundField(context) {
  const samples = createSamples(context)
  const voices = new Set()
  const reflections = new Map()
  const master = context.createBiquadFilter()
  master.type = 'highpass'
  master.frequency.value = 44
  master.Q.value = 0
  master.connect(context.destination)
  const outside = context.createBiquadFilter()
  outside.type = 'lowpass'
  outside.Q.value = 0
  const aperture = context.createGain()
  aperture.gain.value = 0
  outside.connect(aperture).connect(master)
  const random = (a, b) => a + (b - a) * Math.random()
  const time = () => context.currentTime

  // 彼此错开相位与循环长度，风、树梢、雨幕和潮涌的起伏分别由听者所处位置驱动。
  function bed(type, rate, width, offset) {
    let source, silent
    const filter = context.createBiquadFilter()
    filter.type = type
    filter.Q.value = width
    const fader = context.createGain(), stereo = context.createStereoPanner()
    fader.gain.value = 0
    filter.connect(fader).connect(stereo).connect(outside)
    function stop() {
      if (!source) return
      source.stop()
      source.disconnect()
      source = undefined
    }
    return {
      mix(gain, frequency, pan) {
        const t = time()
        // 陆地上不持续运算海浪。听者刚走出范围时先让原声自然消退。
        if (!gain) {
          if (!source) return
          if (silent !== undefined) {
            if (t - silent > 0.85) stop()
            return
          }
          silent = t
        } else {
          silent = undefined
          if (!source) {
            source = context.createBufferSource()
            source.buffer = samples.noise
            source.playbackRate.value = rate
            source.loop = true
            source.connect(filter)
            source.start(t, offset)
          }
        }
        fader.gain.setTargetAtTime(gain, t, 0.12)
        filter.frequency.setTargetAtTime(frequency, t, 0.09)
        stereo.pan.setTargetAtTime(pan, t, 0.06)
      },
      stop,
    }
  }
  const wind = bed('lowpass', 0.81, 0, 0.35)
  const air = bed('lowpass', 0.93, 0, 1.68)
  const foliage = bed('bandpass', 0.75, 0.64, 2.58)
  const rain = bed('lowpass', 1.12, 0, 0.87)
  const spray = bed('bandpass', 0.97, 0.8, 2.1)
  const surf = bed('lowpass', 0.67, 0, 1.2)
  const foam = bed('bandpass', 0.89, 0.45, 0.2)
  const beds = [wind, air, foliage, rain, spray, surf, foam]

  function reverberation(space) {
    if (!reflections.has(space)) {
      const convolver = context.createConvolver()
      convolver.normalize = false
      convolver.buffer = samples.reflection(space)
      convolver.connect(master)
      reflections.set(space, convolver)
    }
    return reflections.get(space)
  }
  function play(name, gain, pan, rate, delay = 0, space) {
    const source = context.createBufferSource()
    source.buffer = samples.sample(name, Math.floor(random(0, 4)))
    source.playbackRate.value = rate
    const level = context.createGain(), stereo = context.createStereoPanner()
    level.gain.value = gain
    stereo.pan.value = Math.max(-1, Math.min(1, pan))
    source.connect(level).connect(stereo).connect(space ? master : outside)
    if (space === 'hall' || space === 'room') stereo.connect(reverberation(space))
    source.onended = () => voices.delete(source)
    voices.add(source)
    source.start(time() + delay)
  }

  let space, next, bird, insect, drip
  const gait = shoeMotion((surface, side, force, water, delay) => {
    const pan = side * random(0.085, 0.19)
    const rate = random(0.93, 1.07) + 0.025 * side
    play(surface, force * random(0.44, 0.51), pan, rate, delay, space)
    if (water > 0.045) play('splash', force * water * 0.28, pan, rate, delay + 0.016, space)
  })

  function mix(p, scene) {
    const { climate, season, hour, sheltered } = scene
    const { rain: drops, wet, snow } = climate
    const trees = relative(p, scene.trees), sea = relative(p, scene.sea)
    const t = time()
    const open = space === 'open'
    const height = p.flying ? Math.max(0, p.y - p.foot - p.eye) : 0
    const ground = 1 / (1 + height / 10)
    const summer = season === 'summer', winter = season === 'winter'
    const sunrise = winter ? 6.7 : summer ? 4.7 : 5.7
    const day = unit(12 - Math.abs(hour - 12) - sunrise + 0.7)
    const reach = open ? (sheltered ? 0.7 : 1) : space === 'hall' ? 0.38 : 0.21
    outside.frequency.setTargetAtTime(open ? (sheltered ? 5600 : 10500) : space === 'hall' ? 2600 : 1280, t, 0.12)
    aperture.gain.setTargetAtTime(reach, t, 0.1)
    const gust = 0.55 + 0.24 * Math.sin(t * 0.58) + 0.15 * Math.sin(t * 1.36) + 0.06 * Math.sin(t * 3.81)
    const swing = Math.sin(t * 0.47 + 2) * 0.24
    const windGain = (0.05 + 0.056 * gust + 0.072 * (1 - ground)) * (0.86 + day * 0.14 + drops * 0.45)
    wind.mix(windGain, 193 + 169 * gust, -0.46 + swing)
    air.mix(windGain * 0.58, 435 + 252 * gust, 0.43 + swing)
    const leaf = trees.level * (winter ? 0.21 : 1) * ground * (1 - 0.78 * snow)
    foliage.mix(leaf * (0.007 + 0.021 * gust), 1460 + 1140 * gust, trees.pan + 0.12 * swing)
    rain.mix(drops * (0.063 + 0.012 * gust), 2320, -0.36)
    spray.mix(drops * (sheltered ? 0.056 : 0.043), sheltered ? 1700 : 3650, 0.48)
    const crest = (0.5 + 0.5 * Math.sin(t * 0.91 + Math.sin(t * 0.37))) ** 2
    const waves = sea.level * Math.sqrt(ground)
    surf.mix(waves * (0.055 + crest * 0.097), 470 + crest * 270, sea.pan)
    foam.mix(waves * (0.008 + crest * 0.026), 2110, sea.pan * 0.79 + swing * 0.45)

    // 离散声源绝不预排长队，天气变化后不会继续调度旧天气的声音。
    if (t >= bird && day > 0 && drops < 0.3 && leaf > 0.03) {
      play('bird', day * leaf * 0.16, trees.pan + random(-0.22, 0.22), random(0.83, 1.1))
      bird = t + random(2.4, 7.5) * (hour < 9 ? 0.73 : 1.48)
    }
    if (t >= insect && day < 0.8 && summer && leaf > 0.04 && drops < 0.35) {
      play('insect', 0.084 * (1 - day) * leaf, random(-0.78, 0.78), random(0.93, 1.03))
      insect = t + random(1.35, 4.6)
    }
    if (t >= drip && wet > 0.04 && ground > 0.3 && (sheltered || drops > 0.04 || trees.level > 0.25)) {
      play('drip', wet * ground * random(0.035, 0.111), random(-0.93, 0.93), random(0.67, 1.38))
      drip = t + random(0.24, 1.29) * (2.63 - 2.21 * drops)
    }
  }

  function reset() {
    gait.reset()
    for (const voice of voices) {
      voice.stop()
      voice.disconnect()
    }
    voices.clear()
    for (const r of reflections.values()) r.disconnect()
    reflections.clear()
    next = time()
    drip = next + random(0.18, 0.69)
    bird = next + random(0.9, 3.4)
    insect = next + random(0.34, 1.85)
  }
  reset()
  return {
    update(player, dt, scene) {
      if (!Number.isFinite(dt) || dt < 0) throw new RangeError('环境音需要有限非负秒数')
      space = scene.space
      gait.update(player, dt, scene)
      if (time() >= next) {
        mix(player, scene)
        next = time() + 0.04
      }
    },
    reset,
    disconnect() {
      master.disconnect()
      reset()
      for (const band of beds) band.stop()
    },
  }
}
