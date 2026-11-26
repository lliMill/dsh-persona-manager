import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  decideInheritance,
  setPolicy,
  setPolicies,
  resetPolicies,
  normalizePolicy,
  UNDETERMINED,
  NO_PRESET,
} from '../src/policy.js'

test('全局关闭 → 一律不注入，优先级最高', () => {
  const r = decideInheritance({
    enabled: false,
    presetId: 'daily-chat',
    entries: [{ presetId: 'daily-chat', policy: 'inherit' }],
    defaultPolicy: 'inherit',
  })
  assert.equal(r.inherit, false)
  assert.equal(r.reason, 'disabled')
})

test('身份无法确定 → fail-closed，不注入', () => {
  for (const presetId of [UNDETERMINED, undefined, null]) {
    const r = decideInheritance({ enabled: true, presetId, defaultPolicy: 'inherit' })
    assert.equal(r.inherit, false)
    assert.equal(r.reason, 'undetermined')
  }
})

test('NO_PRESET 是正常身份，按默认策略走', () => {
  const yes = decideInheritance({ enabled: true, presetId: NO_PRESET, entries: [], defaultPolicy: 'inherit' })
  assert.equal(yes.inherit, true)
  assert.equal(yes.reason, 'default-inherit')

  const no = decideInheritance({ enabled: true, presetId: NO_PRESET, entries: [], defaultPolicy: 'exclude' })
  assert.equal(no.inherit, false)
  assert.equal(no.reason, 'default-exclude')
})

test('显式 exclude 压过 defaultPolicy=inherit', () => {
  const r = decideInheritance({
    enabled: true,
    presetId: 'dlsite-voice-translator-lite',
    entries: [{ presetId: 'dlsite-voice-translator-lite', policy: 'exclude' }],
    defaultPolicy: 'inherit',
  })
  assert.equal(r.inherit, false)
  assert.equal(r.reason, 'explicit-exclude')
})

test('显式 inherit 压过 defaultPolicy=exclude', () => {
  const r = decideInheritance({
    enabled: true,
    presetId: 'daily-chat',
    entries: [{ presetId: 'daily-chat', policy: 'inherit' }],
    defaultPolicy: 'exclude',
  })
  assert.equal(r.inherit, true)
  assert.equal(r.reason, 'explicit-inherit')
})

test('未配置的 preset 按默认策略', () => {
  const r = decideInheritance({
    enabled: true,
    presetId: 'new-preset',
    entries: [{ presetId: 'daily-chat', policy: 'exclude' }],
    defaultPolicy: 'inherit',
  })
  assert.equal(r.inherit, true)
  assert.equal(r.reason, 'default-inherit')
})

test('改默认策略不会覆盖手动设置', () => {
  const entries = [{ presetId: 'daily-chat', policy: 'inherit' }]
  const asExclude = decideInheritance({ enabled: true, presetId: 'daily-chat', entries, defaultPolicy: 'exclude' })
  const asInclude = decideInheritance({ enabled: true, presetId: 'daily-chat', entries, defaultPolicy: 'inherit' })
  assert.equal(asExclude.inherit, true)
  assert.equal(asInclude.inherit, true)
})

test('重复条目 → 保守不注入并带出异常数量', () => {
  const r = decideInheritance({
    enabled: true,
    presetId: 'daily-chat',
    entries: [
      { presetId: 'daily-chat', policy: 'inherit' },
      { presetId: 'daily-chat', policy: 'exclude' },
    ],
    defaultPolicy: 'inherit',
  })
  assert.equal(r.inherit, false)
  assert.equal(r.reason, 'duplicate-entry')
  assert.equal(r.duplicateCount, 2)
})

test('normalizePolicy：未知值回落 default', () => {
  assert.equal(normalizePolicy('inherit'), 'inherit')
  assert.equal(normalizePolicy('exclude'), 'exclude')
  assert.equal(normalizePolicy('default'), 'default')
  assert.equal(normalizePolicy('nonsense'), 'default')
  assert.equal(normalizePolicy(undefined), 'default')
})

test('setPolicy：default 等于删除条目（稀疏存储）', () => {
  const start = [{ presetId: 'a', policy: 'exclude' }]
  const withB = setPolicy(start, 'b', 'inherit')
  assert.deepEqual(withB, [
    { presetId: 'a', policy: 'exclude' },
    { presetId: 'b', policy: 'inherit' },
  ])
  const backToDefault = setPolicy(withB, 'a', 'default')
  assert.deepEqual(backToDefault, [{ presetId: 'b', policy: 'inherit' }])
})

test('setPolicy：同 id 重复写入不会产生第二条', () => {
  const once = setPolicy([], 'x', 'inherit')
  const twice = setPolicy(once, 'x', 'exclude')
  assert.equal(twice.length, 1)
  assert.equal(twice[0].policy, 'exclude')
})

test('setPolicies 批量 + resetPolicies 清空', () => {
  const bulk = setPolicies([], ['a', 'b', 'c'], 'exclude')
  assert.equal(bulk.length, 3)
  assert.deepEqual(bulk.map((e) => e.presetId).sort(), ['a', 'b', 'c'])
  assert.deepEqual(resetPolicies(), [])
})

test('输入脏数据不抛错', () => {
  assert.equal(decideInheritance({ enabled: true, presetId: 'x', entries: 'nope' }).reason, 'default-inherit')
  assert.equal(decideInheritance({ enabled: true, presetId: 'x', entries: [null, undefined, 1] }).reason, 'default-inherit')
})
