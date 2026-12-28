// 只有第一次碰到这种材质时才合成短声。音源和混响都在本机生成，不需要音频文件。
const rate = 24000
const tau = 2 * Math.PI

function randomStream(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
}

// 鞋跟撞击、鞋底摩擦、表面细粒、结构共振。频率以 Hz 计，时间以秒计。
const soles = {
  //             撞击频率  亮度    摩擦频率  摩擦量  细粒数  共振频率
  paving: [      124,   0.49,   2850,   0.39,    17,   420],
  tile:   [      162,   0.86,   4150,   0.15,     1,   870],
  wood:   [      105,   0.52,   1740,   0.19,     3,   228],
  track:  [       92,   0.28,   1240,   0.25,     5,   174],
  grass:  [       85,   0.17,   3600,   0.59,    43,     0],
  soil:   [      109,   0.33,   1980,   0.50,    32,     0],
  metal:  [      150,   0.81,   3100,   0.21,     1,   365],
  mat:    [       79,   0.10,    790,   0.24,     2,     0],
  snow:   [       89,   0.15,   2400,   0.66,    88,     0],
}

function makeSample(context, name, variant) {
  const rand = randomStream(2239 + variant * 3119 + name.charCodeAt(0) * 53)
  const range = (lo, hi) => lo + rand() * (hi - lo)
  const buffer = context.createBuffer(1, Math.round(rate * (name === 'insect' ? 0.72 : 0.39)), rate)
  const data = buffer.getChannelData(0)

  // 两个一阶低通相减形成频带，独立起音和衰减，避免白噪声硬切。
  function burst(at, low, high, attack, decay, gain) {
    const a = 1 - Math.exp(-tau * low / rate)
    const b = 1 - Math.exp(-tau * high / rate)
    const rise = Math.exp(-1 / (rate * attack)), fall = Math.exp(-1 / (rate * decay))
    let m = 0, n = 0, up = 1, down = gain
    for (let i = Math.floor(at * rate); i < data.length && down > 0.0002; ++i) {
      const noise = rand() * 2 - 1
      m += a * (noise - m)
      n += b * (noise - n)
      data[i] += (n - m) * (1 - up) * down
      up *= rise
      down *= fall
    }
  }

  // 短时变频的振动，用于空心材质的余振、气泡和鸟叫。
  function ring(at, start, end, decay, gain, attack = 0.001) {
    const rise = Math.exp(-1 / (rate * attack)), fall = Math.exp(-1 / (rate * decay))
    let up = 1, down = 1, phase = 0
    for (let i = Math.floor(at * rate); i < data.length && down > 0.001; ++i) {
      phase += (tau / rate) * (end + (start - end) * down)
      data[i] += Math.sin(phase) * (1 - up) * down * gain
      up *= rise
      down *= fall
    }
  }

  if (name === 'bird') {
    const start = range(2550, 3660)
    const peak = start * range(1.23, 1.56)
    const second = range(0.09, 0.22)
    ring(0, start, peak, 0.027, 0.25, 0.009)
    ring(0.011, 1.12 * start, 1.32 * peak, 0.012, 0.08, 0.004)
    ring(second, peak, start * 0.78, 0.034, 0.22, 0.012)
    burst(second, 2300, 5200, 0.004, 0.021, 0.11)
  } else if (name === 'insect') {
    const f = range(3970, 4620)
    for (let i = 0; i < 6; ++i) {
      const at = i * 0.036 + range(0, 0.003)
      ring(at, f, f * 0.975, 0.009, 0.19, 0.005)
      ring(at + 0.33, f, f * 0.979, 0.012, 0.13, 0.006)
    }
  } else if (name === 'drip' || name === 'splash') {
    const splash = name === 'splash'
    burst(0, 160, 3100, 0.001, splash ? 0.03 : 0.009, 0.76)
    for (let i = 0; i < (splash ? 25 : 3); ++i) {
      const at = rand() ** 2 * (splash ? 0.16 : 0.025)
      const f = range(660, 2940)
      ring(at, f * 0.66, f * 1.26, range(0.002, 0.008), range(0.03, 0.13), 0.0003)
      burst(at, 750, 6100, 0.0003, range(0.002, 0.01), range(0.12, 0.38))
    }
  } else {
    const [f, edge, rub, drag, count, mode] = soles[name]
    const toe = range(0.044, 0.079)
    // 鞋跟落地、脚掌压平，最后才有松动的碎粒撞击或织物擦响。
    burst(0, 43, f * 3.3, 0.0022, 0.031, 1.62)
    ring(0.002, 1.47 * f, 0.7 * f, 0.023, 0.21, 0.003)
    burst(0.001, 370, 5200, 0.0008, 0.01, edge)
    burst(toe, 80, 660, 0.004, 0.021, 0.77)
    burst(toe, 310, 5100, 0.0026, 0.014, edge * 0.62)
    burst(toe * 0.61, 470, rub, 0.024, 0.054, drag)
    for (let i = 0; i < count; ++i) {
      const f = range(1200, 6700), at = range(0.008, 0.163)
      burst(at, 420, f, 0.0005, range(0.001, 0.007), drag * range(0.1, 0.48))
    }
    if (mode) {
      const hard = name === 'metal' || name === 'wood'
      ring(0.001, mode, mode * 0.99, hard ? 0.058 : 0.02, hard ? 0.155 : 0.063)
      ring(toe, mode * 1.91, mode * 1.88, 0.029, 0.036)
      if (name === 'metal') ring(0.002, 1021, 1012, 0.072, 0.069)
    }
  }
  return buffer
}

// 使用不对称的左右早期反射，再接由深至浅的漫反射尾音。避免把单次脚步复制成节拍。
function reflection(context, hall) {
  const hz = context.sampleRate, seconds = hall ? 1.25 : 0.58
  const ir = context.createBuffer(2, Math.ceil(seconds * hz), hz)
  const rand = randomStream(hall ? 304 : 443)
  for (let c = 0; c < 2; ++c) {
    const a = ir.getChannelData(c)
    for (const at of hall ? [0.012, 0.027, 0.047, 0.069] : [0.007, 0.012, 0.018, 0.031]) {
      a[Math.floor(hz * (at + rand() * 0.004))] += 0.32 * Math.exp(-at * 18)
    }
    const decay = Math.exp(-6.91 / a.length)
    let tone = 0, energy = 0.02 * Math.sqrt(48000 / hz)
    for (let i = Math.round(hz * (hall ? 0.031 : 0.016)); i < a.length; i++) {
      tone += (rand() * 2 - 1 - tone) * (0.46 - 0.32 * i / a.length)
      a[i] += tone * energy
      energy *= decay
    }
  }
  return ir
}

export function createSamples(context) {
  const rand = randomStream(86527)
  const noise = context.createBuffer(1, rate * 3, rate)
  const data = noise.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = rand() * 2 - 1
  const bank = new Map()
  return {
    noise,
    sample(name, variant) {
      const key = name + variant
      if (!bank.has(key)) bank.set(key, makeSample(context, name, variant))
      return bank.get(key)
    },
    reflection(space) {
      if (!bank.has(space)) bank.set(space, reflection(context, space === 'hall'))
      return bank.get(space)
    },
  }
}
