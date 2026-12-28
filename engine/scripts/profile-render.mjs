// 在独立的 Chrome 页面采样现有构建。示例见 docs/渲染性能.md。
import { parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readCampusOptions, seasons, weatherNames } from '../src/campus.js'
import { readQuality } from '../src/quality.js'
import { installMeter } from './profile-meter.mjs'
import { createPassMeter } from './profile-passes.mjs'

export function optionsFor(args) {
  const options = { passes: { type: 'boolean', default: false }, touch: { type: 'boolean', default: false } }
  for (const name of ['hash', 'time', 'season', 'condition', 'quality', 'width', 'height', 'warmup', 'dpr',
    'duration', 'repeat', 'motion', 'output', 'baseline']) options[name] = { type: 'string' }
  const { positionals, values } = parseArgs({ args, options, allowPositionals: true })
  if (positionals.length !== 1) throw new Error('请传入一份已构建的 dist/index.html')
  const { hash, time = '15:12', season = 'summer', condition = 'sunny', quality, motion = 'turn', output } = values
  if (!hash?.trim() || hash.startsWith('#')) throw new Error('--hash 需要不含开头 # 的场景链接')
  if (!/^\d{2}:\d{2}$/.test(time)) throw new Error('--time 需要 HH:MM')
  for (const key of ['output', 'baseline']) {
    if (values[key] !== undefined && !values[key].trim()) throw new Error('--' + key + ' 需要文件路径')
  }
  const url = pathToFileURL(resolve(positionals[0]))
  url.search = new URLSearchParams({ time, season, condition })
  url.hash = hash
  readCampusOptions(url.search)
  if (quality !== undefined) {
    url.searchParams.set('quality', quality)
    readQuality(url.search)
  }
  if (!['turn', 'walk', 'idle'].includes(motion)) throw new Error('未知动作 ' + motion)
  function number(key, preset, min, max, whole = true) {
    const raw = values[key] ?? String(preset)
    const value = Number(raw)
    if (!raw.trim() || !Number.isFinite(value) || (whole && !Number.isInteger(value)) || value < min || value > max)
      throw new Error('--' + key + ' 需为 ' + min + ' 到 ' + max + ' 之间的' + (whole ? '整数' : '数值'))
    return value
  }
  const viewport = { width: number('width', 960, 64, 4096), height: number('height', 540, 64, 4096) }
  return { url, output, baseline: values.baseline, passes: values.passes, touch: values.touch, dpr: number('dpr', 1, .5, 4, false),
    viewport, time, season, condition, quality, motion, repeat: number('repeat', 1, 1, 20),
    warmup: number('warmup', 2, 0, 300, false), duration: number('duration', 6, .5, 600, false) }
}

const round = n => Math.round(n * 100) / 100
function stats(values) {
  const sorted = values.sort((a, b) => a - b)
  const p = frac => round(sorted[Math.ceil(sorted.length * frac) - 1])
  return { p50: p(.5), p95: p(.95), max: p(1) }
}
function intervals(times) {
  return stats(times.slice(1).map((time, i) => time - times[i]))
}

// 同一帧里同类镜像、亮部滤波等先相加。只在发生该通道的帧上计算分位数。
function summarizePasses(frames, gpuTimer) {
  const groups = new Map()
  for (const frame of frames) {
    for (const [role, row] of Object.entries(frame.stages)) {
      if (!groups.has(role)) groups.set(role, [])
      groups.get(role).push(row)
    }
  }
  const result = {}
  for (const [role, rows] of groups) {
    const total = name => rows.reduce((sum, row) => sum + row[name], 0)
    result[role] = {
      activeFrames: rows.length, passes: total('passes'), calls: total('calls'), triangles: total('triangles'),
      cpuSubmitMs: stats(rows.map(row => row.cpuMs)),
      gpuMs: gpuTimer === 'ok' ? stats(rows.map(row => row.gpuMs)) : null,
    }
  }
  return result
}

// 本帧首条绘制指令到下一绘制帧首条指令的间隔，包含浏览器调度和等待。
// 保留最后一帧的工作量，不给它补造间隔。单帧取景列表只用于聚合。
function summarizeSecondary(frames) {
  function bucket() {
    return { frames: 0, calls: 0, triangles: 0, secondaryCalls: 0, secondaryTriangles: 0, intervals: [] }
  }
  const byCount = { 0: bucket(), 1: bucket(), 2: bucket(), '3+': bucket() }
  const byViewport = new Map()
  function add(row, frame, next) {
    const secondary = frame.stages.secondary
    row.frames++
    row.calls += frame.calls
    row.triangles += frame.triangles
    row.secondaryCalls += secondary?.calls ?? 0
    row.secondaryTriangles += secondary?.triangles ?? 0
    if (next) row.intervals.push(next.t - frame.t)
  }
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i], next = frames[i + 1]
    const views = frame.stages.secondary?.viewports ?? []
    add(byCount[views.length < 3 ? views.length : '3+'], frame, next)
    if (!views.length) continue
    // 屏幕动态缩放时组合数可能很大。保留前 16 种，其余仍计入总量。
    let key = [...views].sort().join('+')
    if (!byViewport.has(key) && byViewport.size >= 16) key = 'other'
    if (!byViewport.has(key)) byViewport.set(key, bucket())
    add(byViewport.get(key), frame, next)
  }
  for (const row of [...Object.values(byCount), ...byViewport.values()]) {
    const intervals = row.intervals
    row.percent = round(100 * row.frames / frames.length)
    row.intervals = intervals.length
    row.drawMs = intervals.length ? stats(intervals) : null
    row.over50Ms = intervals.filter(ms => ms > 50).length
  }
  return { byCount, byViewport: Object.fromEntries(byViewport) }
}

export function summarize(sample, { motion, quality }) {
  const { frames, raf, ...meta } = sample
  if (quality && quality !== meta.quality) throw new Error('未启用请求的画质 ' + quality + '，实际 ' + meta.quality)
  if (frames.length < 2) throw new Error('实际绘制帧数不足，请检查场景或延长采样')
  const views = frames.map(f => f.pose).filter(Boolean)
  const start = views[0]
  let yaw = 0, distance = 0
  for (const view of views) {
    const angle = view.yaw - start.yaw
    yaw = Math.max(yaw, Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))))
    distance = Math.max(distance, Math.hypot(view.x - start.x, view.z - start.z))
  }
  if (motion === 'turn' && yaw < .12) throw new Error('未检测到主视图转向')
  if (motion === 'walk' && distance < .2) throw new Error('未检测到有效行走，请检查机位和遮挡')
  // 静止时 Three.js 可命中矩阵缓存，整个采样期间都无需再上传相机矩阵。
  if (motion === 'idle' && (yaw >= .12 || distance >= .2)) throw new Error('静止采样检测到镜头移动')
  if (meta.gpuTimer) {
    meta.stages = summarizePasses(frames, meta.gpuTimer)
    meta.secondaryFrames = summarizeSecondary(frames)
  }
  return { ...meta, elapsedMs: round(raf.at(-1) - raf[0]), rafCount: raf.length - 1, drawFrames: frames.length,
    rafMs: intervals(raf), drawMs: intervals(frames.map(f => f.t)), calls: stats(frames.map(f => f.calls)),
    triangles: stats(frames.map(f => f.triangles)), cameraSamples: views.length,
    maxTurnDegrees: round(yaw * 180 / Math.PI), maxWalkMeters: round(distance) }
}

// 不把两次运行的全部帧混在一起，避免帧率较高的轮次在汇总时占更大权重。
export function compareProfiles(before, after) {
  function setup(report) {
    const url = new URL(report.url)
    url.searchParams.delete('quality')
    url.searchParams.sort()
    const { viewport, browser, motion, warmup, duration, runs } = report
    const school = decodeURIComponent(url.pathname.split('/').at(-3))
    return [school, url.hash, url.search, viewport.width, viewport.height, browser,
      motion, warmup, duration, !!report.passes, !!report.touch, report.dpr ?? 1, runs.length, ...runs.map(run => run.renderer)]
  }
  if (JSON.stringify(setup(before)) !== JSON.stringify(setup(after)))
    throw new Error('基线中的学校、机位、环境、视口、浏览器、渲染器、动作或采样设置不一致')
  function compare(get) {
    const values = [before, after].map(report => report.runs.map(get))
    if (!values.every(list => list.length && list.every(Number.isFinite))) throw new Error('基线缺少有效的采样数据')
    const [a, b] = values.map(list => stats(list).p50)
    return { before: a, after: b, percent: a ? round(100 * (b / a - 1)) : null }
  }
  return {
    reference: before.url,
    drawP50Ms: compare(run => run.drawMs.p50),
    drawP95Ms: compare(run => run.drawMs.p95),
    callsP50: compare(run => run.calls.p50),
    trianglesP50: compare(run => run.triangles.p50),
    targetPeakBytes: [...before.runs, ...after.runs].some(run => run.incomplete)
      ? null : compare(run => run.targetPeakBytes),
  }
}

async function measure(browser, options) {
  const { viewport, url, time, season, condition, warmup, duration, motion, touch, dpr } = options
  const page = await browser.newPage({
    viewport, reducedMotion: 'no-preference', deviceScaleFactor: dpr, hasTouch: touch, isMobile: touch,
  })
  const errors = new Set()
  page.on('pageerror', error => errors.add(error.message))
  page.on('requestfailed', req => errors.add(req.failure()?.errorText + ' ' + req.url().slice(0, 200)))
  page.on('console', msg => {
    if (msg.type() === 'error' || /INVALID_(ENUM|VALUE|OPERATION|FRAMEBUFFER_OPERATION)|CONTEXT_LOST|feedback loop|WebGL.*OUT_OF_MEMORY/i.test(msg.text()))
      errors.add(msg.text().slice(0, 900))
  })
  try {
    page.setDefaultTimeout(120000)
    if (options.passes) {
      await page.addInitScript({ content: '(' + installMeter.toString() + ')(' + createPassMeter.toString() + ')' })
    } else await page.addInitScript(installMeter)
    const start = performance.now()
    await page.goto(url.href)
    await page.waitForFunction(() => {
      const status = document.querySelector('#busy,#status[role=status]')
      return !status?.checkVisibility() || /失败|无法|丢失/.test(status.innerText)
    })
    const readyMs = round(performance.now() - start)
    const problems = await page.locator('#busy:visible,#status[role=status]:visible,#problem:visible').allTextContents()
    if (problems.length) throw new Error(problems.join(' '))
    const state = await page.evaluate(() => ({
      touch: matchMedia('(pointer: coarse)').matches, dpr: devicePixelRatio,
      hash: location.hash, time: document.querySelector('#readout,#time')?.textContent.trim(),
      labels: [...document.querySelectorAll('button[aria-pressed=true],select option:checked')].map(el => el.textContent.trim()),
    }))
    if (state.touch !== touch || Math.abs(state.dpr - dpr) > .001 ||
        state.hash !== url.hash || state.time !== time || !state.labels.includes(weatherNames[condition]) ||
        !state.labels.some(s => s === seasons[season] || s === seasons[season] + '季'))
      throw new Error('实际场景和指定参数不符 ' + JSON.stringify(state))
    await page.locator('canvas#scene:visible').focus()
    let timer
    try {
      const sample = await Promise.race([
        page.evaluate(params => window.sampleCampus(params), { warmup, duration, motion }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('采样超时')), (warmup + duration + 25) * 1000) }),
      ])
      if (errors.size) throw new Error([...errors].join('\n'))
      return { readyMs, ...summarize(sample, options) }
    } finally {
      clearTimeout(timer)
    }
  } finally {
    await page.close()
  }
}

// 单文件成品可能含有几十兆模型与图片。结束计时后分块计算摘要，便于确认不同目录下的成品是否一致。
export async function buildDigest(file) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return hash.digest('hex')
}

async function main(args) {
  const options = optionsFor(args)
  const { output, url, repeat, motion, warmup, duration, viewport } = options
  const file = new URL(url)
  file.search = file.hash = ''
  const build = await stat(file)
  if (!build.isFile()) throw new Error('请传入成品文件的路径，不能传入目录')
  if (output && existsSync(output)) throw new Error('报告已存在 ' + output)
  const baseline = options.baseline ? JSON.parse(await readFile(options.baseline, 'utf8')) : null
  if (options.baseline && (!Array.isArray(baseline?.runs) || !baseline.runs.length))
    throw new Error('基线缺少采样轮次 ' + options.baseline)
  const { chromium } = await import('@playwright/test')
  const browser = await chromium.launch({ channel: 'chrome', timeout: 120000 })
  try {
    const runs = []
    let sha256
    for (let i = 0; i < repeat; i++) {
      runs.push(await measure(browser, options))
      if (i === repeat - 1) sha256 = await buildDigest(file)
      const current = await stat(file)
      if (build.ino !== current.ino || build.mtimeMs !== current.mtimeMs || build.size !== current.size)
        throw new Error('采样过程中成品发生变化，请使用固定构建复测')
    }
    const report = { url, buildBytes: build.size, modified: build.mtime, sha256, browser: browser.version(),
      viewport, motion, warmup, duration, passes: options.passes, touch: options.touch, dpr: options.dpr, runs }
    if (baseline) report.comparison = compareProfiles(baseline, report)
    const json = JSON.stringify(report, null, 2) + '\n'
    if (output) await writeFile(output, json, { flag: 'wx' })
    process.stdout.write(json)
  } finally {
    await browser.close()
  }
}

if (import.meta.main) await main(process.argv.slice(2))
