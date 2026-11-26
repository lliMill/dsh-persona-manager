import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildMigrationResult, MIGRATION_SOURCE } from '../src/migrate.js'

/** 模拟原插件 config（cordis.patch.yml 里 cosplay-core 的 config 段）。 */
const SOURCE = {
  enabled: true,
  thinkingStyle: 'role',
  activeRole: 'role-example-002',
  roles: [
    { id: 'blue-fat-whale', name: '蓝色大肥鱼', style: '软糯' },
    { id: 'role-example-002', name: '蓝色大肥鱼', style: '更软', customField: '保留我' },
  ],
}

const FIXED_NOW = new Date('2026-11-25T00:00:00.000Z')

test('基本迁移：源角色全部导入，activeRole 指向源当前角色', () => {
  const r = buildMigrationResult({ source: SOURCE, sourceVersion: '0.5.1', now: FIXED_NOW })
  assert.equal(r.roles.length, 2)
  assert.deepEqual(r.report.added, ['blue-fat-whale', 'role-example-002'])
  assert.equal(r.activeRoleId, 'role-example-002')
  assert.equal(r.report.activeRoleSource, 'source')
  assert.equal(r.thinkingStyle, 'role')
  assert.deepEqual(r.migration, { from: MIGRATION_SOURCE, version: '0.5.1', at: '2026-11-25T00:00:00.000Z' })
})

test('本地优先：同 id 的本地角色不被源覆盖', () => {
  const local = {
    roles: [{ id: 'blue-fat-whale', name: '本地改过的蓝色大肥鱼', style: '本地风格' }],
    activeRoleId: 'blue-fat-whale',
    thinkingStyle: 'neutral',
  }
  const r = buildMigrationResult({ source: SOURCE, local, now: FIXED_NOW })
  const whale = r.roles.find((x) => x.id === 'blue-fat-whale')
  assert.equal(whale.name, '本地改过的蓝色大肥鱼')
  assert.equal(whale.style, '本地风格')
  assert.deepEqual(r.report.kept, ['blue-fat-whale'])
  assert.deepEqual(r.report.added, ['role-example-002'])
  assert.equal(r.report.activeRoleSource, 'local')
})

test('activeRole 在合并结果中不存在 → 置空并记警告', () => {
  const r = buildMigrationResult({
    source: { ...SOURCE, activeRole: 'ghost-id' },
    now: FIXED_NOW,
  })
  assert.equal(r.activeRoleId, '')
  assert.equal(r.report.activeRoleId, null)
  assert.equal(r.report.activeRoleSource, 'none')
  assert.ok(r.report.warnings.some((w) => w.field === 'activeRole'))
})

test('thinkingStyle：源非法时保留本地', () => {
  const r = buildMigrationResult({
    source: { ...SOURCE, thinkingStyle: 'weird' },
    local: { thinkingStyle: 'neutral' },
    now: FIXED_NOW,
  })
  assert.equal(r.thinkingStyle, 'neutral')
})

test('enabled 恒不导入', () => {
  const r = buildMigrationResult({ source: { ...SOURCE, enabled: true }, now: FIXED_NOW })
  assert.equal(r.report.importedEnabled, false)
  assert.equal('enabled' in r, false, '结果对象不应带 enabled 字段')
})

test('未知顶层字段在迁移路径保真', () => {
  const r = buildMigrationResult({ source: SOURCE, now: FIXED_NOW })
  const whale = r.roles.find((x) => x.id === 'role-example-002')
  const raw = JSON.parse(whale.extensionsRaw)
  assert.equal(raw.internal.customField, '保留我')
})

test('坏卡跳过并记录 index 与原因', () => {
  const r = buildMigrationResult({
    source: {
      roles: [
        { id: 'ok', name: '好卡' },
        { id: 'no-name' },
        null,
        { id: 'ok', name: '重复 id' },
      ],
    },
    now: FIXED_NOW,
  })
  assert.deepEqual(r.report.added, ['ok'])
  assert.deepEqual(
    r.report.skipped.map((s) => ({ index: s.index, reason: s.reason })),
    [
      { index: 1, reason: 'invalid-card' },
      { index: 2, reason: 'invalid-card' },
      { index: 3, reason: 'duplicate-id' },
    ],
  )
})

test('源为空 / 类型错误 → 安全返回空结果，不抛错', () => {
  for (const source of [null, undefined, {}, { roles: 'nope' }, { roles: [] }, 42]) {
    const r = buildMigrationResult({ source, now: FIXED_NOW })
    assert.ok(Array.isArray(r.roles))
    assert.equal(r.activeRoleId, '')
    assert.equal(r.thinkingStyle, 'neutral')
    assert.equal(r.report.added.length, 0)
  }
})

test('幂等：重复迁移同一份源不会产生重复角色', () => {
  const first = buildMigrationResult({ source: SOURCE, now: FIXED_NOW })
  // 第二次：源不变，第一次的结果作为本地配置
  const second = buildMigrationResult({
    source: SOURCE,
    local: { roles: first.roles, activeRoleId: first.activeRoleId, thinkingStyle: first.thinkingStyle },
    now: FIXED_NOW,
  })
  assert.deepEqual(second.roles, first.roles)
  assert.deepEqual(second.report.added, [])
  assert.equal(second.report.kept.length, first.roles.length)
})

test('缺 id 的角色卡直接跳过（不生成 id）', () => {
  const r = buildMigrationResult({
    source: { roles: [{ name: '没有 id 的卡', style: 'x' }] },
    now: FIXED_NOW,
  })
  assert.equal(r.roles.length, 0)
  assert.deepEqual(r.report.added, [])
  assert.deepEqual(r.report.skipped, [{ index: 0, reason: 'missing-id' }])
})

test('同名但缺 id 的卡不会互相覆盖，也不产生新角色', () => {
  const r = buildMigrationResult({
    source: { roles: [{ name: '同名', style: 'a' }, { name: '同名', style: 'b' }] },
    now: FIXED_NOW,
  })
  assert.equal(r.roles.length, 0)
  assert.deepEqual(
    r.report.skipped.map((s) => s.reason),
    ['missing-id', 'missing-id'],
  )
})

test('report 结构完整，字段类型正确', () => {
  const r = buildMigrationResult({ source: SOURCE, sourceVersion: '0.5.1', now: FIXED_NOW })
  assert.ok(Array.isArray(r.report.added))
  assert.ok(Array.isArray(r.report.kept))
  assert.ok(Array.isArray(r.report.skipped))
  assert.ok(Array.isArray(r.report.warnings))
  assert.equal(typeof r.report.importedEnabled, 'boolean')
  assert.equal(r.report.sourceVersion, '0.5.1')
})
