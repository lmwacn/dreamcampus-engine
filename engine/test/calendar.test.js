import test from 'node:test'
import assert from 'node:assert/strict'
import { campusDate, createCalendar } from '../src/calendar.js'
import { createCampusCycle, daySeconds } from '../src/campus.js'

const day = daySeconds * 1000
const hour = day / 24

test('清晨六点换季，跨午夜不换季，48 分钟走完春夏秋冬', () => {
  assert.equal(4 * day, 48 * 60000)
  for (const [i, season] of ['spring', 'summer', 'autumn', 'winter'].entries()) {
    const dawn = i * day
    assert.equal(campusDate(dawn).hour, 6)
    assert.equal(campusDate(dawn + 18 * hour).hour, 0)
    assert.equal(campusDate(dawn).season, season)
    assert.equal(campusDate(dawn + day - 1).season, season)
    assert.deepEqual(campusDate(dawn + 4 * day), campusDate(dawn))
  }
  assert.throws(() => campusDate(NaN), RangeError)
  assert.equal(campusDate(-1).season, 'winter')
})

test('雨前先阴，雨后转晴，自动降雪限定在冬季', () => {
  const episodes = [[], [], [], []]
  for (let i = 0; i < 4; i++) {
    for (let m = 0; m < 1440; m++) {
      const { condition } = campusDate(i * day + m * hour / 60)
      if (condition !== episodes[i].at(-1)) episodes[i].push(condition)
    }
  }
  for (const i of [0, 1]) assert.deepEqual(episodes[i], ['sunny', 'cloudy', 'rain', 'after', 'sunny'])
  assert.ok(!episodes[2].includes('snow'))
  assert.deepEqual(episodes[3], ['cloudy', 'snow', 'cloudy', 'sunny'])
})

test('本地从学校初值出发，低帧率只更新目标天气，暂停不补算', () => {
  const { clock } = createCampusCycle({ hour: 14.5 })
  const log = []
  const cal = createCalendar(clock, { season: 'summer', apply: (...entry) => log.push(entry) })
  cal.frame(100, true)
  assert.equal(clock.text, '14:30')
  cal.frame(100 + 1.5 * hour, true)
  cal.frame(200 + 1.5 * hour, true)
  assert.deepEqual(log, [['summer', 'cloudy']])
  cal.frame(100 + day, true)
  assert.equal(clock.text, '14:30')
  assert.deepEqual(log[1], ['autumn', 'cloudy'])
  cal.frame(100 + 2 * day, false)
  cal.frame(100 + 3 * day, true)
  assert.equal(clock.text, '14:30')
  assert.equal(log.length, 2)
  cal.frame(100 + 4 * day, true)
  assert.deepEqual(log[2], ['winter', 'snow'])
  cal.frame(100 + 6 * day, true)
  assert.deepEqual(log[3], ['summer', 'sunny'])
})

test('同校连接分别于启动、重连和切回前台校时，手动时间不受服务器覆盖', () => {
  const client = (now) => {
    const cycle = createCampusCycle({ hour: 7.4 })
    const win = Object.assign(new EventTarget(), { performance: { now: () => now } })
    const doc = Object.assign(new EventTarget(), {
      defaultView: win,
      createElement: () => ({
        dataset: {}, children: [], append(el) { this.children.push(el) },
        setAttribute(k, v) { this[k] = v }, remove() { this.removed = true },
      }),
    })
    const panel = { ownerDocument: doc, prepend(group) { this.group = group } }
    const log = []
    const receive = ms => win.dispatchEvent(new CustomEvent('campus:time', { detail: ms }))
    cycle.bindVisibility(doc)
    const unbind = cycle.bindCalendar(panel, {
      season: 'summer', apply: (...item) => log.push(item), onMode() {},
    })
    const [auto, fixed] = panel.group.children
    assert.equal(auto.type, 'button')
    assert.equal(auto['aria-pressed'], 'true')
    assert.equal(fixed['aria-pressed'], 'false')
    return { cycle, panel, auto, fixed, receive, unbind, log, doc }
  }
  const a = client(100), b = client(4000)
  const noon = 3 * day + 6 * hour
  a.receive(noon)
  b.receive(noon + 1_000)
  a.cycle.frame(1100)
  b.cycle.frame(4000)
  assert.equal(a.cycle.clock.text, '12:02')
  assert.equal(b.cycle.clock.text, a.cycle.clock.text)
  assert.deepEqual(a.log, [['winter', 'snow']])
  assert.deepEqual(b.log, a.log)
  a.fixed.onclick()
  a.cycle.clock.set(15.2)
  a.receive(day)
  a.cycle.frame(100 + 6 * hour)
  assert.equal(a.cycle.clock.text, '15:12')
  assert.equal(a.cycle.automatic, false)
  assert.equal(a.auto['aria-pressed'], 'false')
  assert.equal(a.log.length, 1)
  a.auto.onclick()
  a.cycle.frame(100 + 6 * hour)
  assert.equal(a.cycle.clock.text, '12:00')
  assert.deepEqual(a.log[1], ['summer', 'sunny'])
  b.doc.hidden = true
  b.doc.dispatchEvent(new Event('visibilitychange'))
  b.cycle.frame(4000 + 5 * hour)
  b.doc.hidden = false
  b.doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(b.cycle.frame(4000 + day).dt, 0)
  assert.deepEqual(b.log[1], ['spring', 'cloudy'])
  assert.equal(b.cycle.clock.text, '12:02')
  b.cycle.fixClimate()
  b.cycle.clock.playing = true
  b.cycle.frame(4000 + day)
  b.cycle.frame(4000 + 2 * day)
  assert.equal(b.log.length, 2)
  b.unbind()
  assert.equal(b.panel.group.removed, true)
  assert.equal(b.cycle.automatic, false)
})
