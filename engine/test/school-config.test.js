import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seasons, weatherNames } from '@dreamcampus/engine/campus'
import schema from '@dreamcampus/engine/school.schema.json' with { type: 'json' }
import { validateSchoolEnvironment } from '@dreamcampus/engine/outdoors'

test('编辑器提示与引擎使用同样的天气、季节、坐标和时间范围', () => {
  const school = { latitude: 36, north: 0, hour: 7.4, season: 'summer', condition: 'sunny' }
  assert.equal(schema.additionalProperties, false)
  const { required, properties } = schema
  validateSchoolEnvironment(school)
  assert.deepEqual(properties.season.enum, Object.keys(seasons))
  assert.deepEqual(properties.condition.enum, Object.keys(weatherNames))
  assert.deepEqual(properties.east.enum, [1, -1])
  for (const key of Object.keys(school)) assert.ok(Object.hasOwn(properties, key), key)
  assert.deepEqual(required, ['latitude', 'north', 'hour', 'season', 'condition'])
  const { latitude, hour } = properties
  for (const pole of [latitude.minimum, latitude.maximum]) {
    validateSchoolEnvironment({ ...school, latitude: pole, hour: hour.minimum })
    assert.throws(() => validateSchoolEnvironment({ ...school, latitude: pole * 1.01 }), /latitude/)
  }
  validateSchoolEnvironment({ ...school, hour: hour.exclusiveMaximum - 1 / 60 })
  assert.throws(() => validateSchoolEnvironment({ ...school, hour: hour.exclusiveMaximum }), /hour/)
})

test('学校基础配置拒绝缺少的方位、时刻、季节和天气', () => {
  const sample = { latitude: -33.4, north: 38.1, hour: 0, season: 'spring', condition: 'sunny' }
  validateSchoolEnvironment(sample)
  for (const key of Object.keys(sample)) {
    const other = { ...sample }
    delete other[key]
    assert.throws(() => validateSchoolEnvironment(other), new RegExp(key))
  }
  for (const override of [
    { latitude: -91 }, { latitude: null }, { north: NaN }, { east: 2 }, { hour: 24 },
    { hour: -.5 }, { season: 'winter2' }, { condition: 'rainy' },
  ]) assert.throws(() => validateSchoolEnvironment({ ...sample, ...override }), RangeError)
})

test('学校配置只接受声明过的字段和原始类型，不把数组当成天气字符串', () => {
  const school = { latitude: 36, north: 25, hour: 11.25, season: 'summer', condition: 'sunny' }
  for (const value of [null, [], 'school', true]) {
    assert.throws(() => validateSchoolEnvironment(value), /school.json/)
  }
  for (const [field, value] of [
    ['eats', -1], ['__proto__', 1], ['constructor', 'x'], ['season', ['winter']],
    ['condition', ['rain']], ['condition', { toString: 'rain' }], ['east', '1'],
    ['name', '   '], ['name', 7], ['$schema', false],
  ]) {
    assert.throws(() => validateSchoolEnvironment({ ...school, [field]: value }),
      error => error instanceof RangeError && error.message.includes(field), field)
  }
  validateSchoolEnvironment({ ...school, east: -1, name: '南区', $schema: './school.schema.json' })
})
