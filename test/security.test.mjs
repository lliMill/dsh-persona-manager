/**
 * security.test.mjs — 发布前的健壮性与安全边界回归。
 *
 * 这些用例不验证「功能对不对」，只验证**坏输入不会导致意外注入或崩溃**。
 * 每条都对应一个公开发布时会被人试到的场景：手改配置、旧插件数据、畸形 V2 卡、
 * 超长文本、服务缺失。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readState, createPersonaProvider, renderPersona, resolvePresetId } from '../src/runtime.js'
import { decideInheritance, validatePolicies, UNDETERMINED, NO_PRESET } from '../src/policy.js'
import { normalizeRoles, fromV2Card, normalizeRole } from '../src/store.js'

function ref(value) {
  return { get: () => value }
}

function makeConfig(overrides = {}) {
  const base = {
    enabled: ref(true),
    thinkingStyle: ref('neutral'),
    defaultPolicy: ref('inherit'),
    activeRoleId: ref('whale'),
    roles: ref([{ id: 'whale', name: '蓝色大肥鱼', description: '海洋系少女' }]),
    agentPolicies: ref([]),
    hiddenPresets: ref([]),
    presetOrder: ref([]),
    migration: ref({}),
  }
  return { ...base, ...overrides }
}

function providerFor(config, { presetId = 'daily-chat' } = {}) {
  return createPersonaProvider({
    readState: () => readState(config),
    resolvePreset: () => presetId,
    render: renderPersona,
  })
}

// ── 1. 配置结构损坏：一律 fail-closed ─────────────────────────────────────

test('roles 不是数组时代理人不注入', () => {
  const provider = providerFor(makeConfig({ roles: ref('not-an-array') }))
  assert.equal(provider({}), '')
})

test('agentPolicies 不是数组时不注入（否则 defaultPolicy=inherit 会误注入）', () => {
  const provider = providerFor(makeConfig({ agentPolicies: ref('broken') }))
  assert.equal(provider({}), '')
})

test('agentPolicies 含非法条目时不注入', () => {
  const config = makeConfig({
    agentPolicies: ref([{ presetId: 'daily-chat', policy: 'exlcude' }]), // 拼错
  })
  const provider = providerFor(config)
  assert.equal(provider({}), '')
})

test('配置读取抛错时不注入', () => {
  const config = makeConfig({
    roles: {
      get() {
        throw new Error('storage unreadable')
      },
    },
  })
  const provider = providerFor(config)
  assert.equal(provider({}), '')
})

test('enabled 不是布尔值时不注入', () => {
  const provider = providerFor(makeConfig({ enabled: ref('true') }))
  assert.equal(provider({}), '')
})

// ── 2. 预设身份：异常形状必须 UNDETERMINED，不能当成 NO_PRESET ────────────

test('registry 抛错 → UNDETERMINED', () => {
  const registry = {
    presetForSession() {
      throw new Error('session gone')
    },
  }
  assert.equal(resolvePresetId({ registry, agent: { session: {} } }), UNDETERMINED)
})

test('registry 返回异常形状 → UNDETERMINED', () => {
  for (const value of [42, true, {}, []]) {
    const registry = { presetForSession: () => value }
    assert.equal(resolvePresetId({ registry, agent: { session: {} } }), UNDETERMINED, String(value))
  }
})

test('没有 session 或没有 registry → UNDETERMINED', () => {
  assert.equal(resolvePresetId({ registry: {}, agent: {} }), UNDETERMINED)
  assert.equal(resolvePresetId({ registry: undefined, agent: { session: {} } }), UNDETERMINED)
})

test('registry 明确返回 null → NO_PRESET（正常状态，不是异常）', () => {
  const registry = { presetForSession: () => null }
  assert.equal(resolvePresetId({ registry, agent: { session: {} } }), NO_PRESET)
})

test('UNDETERMINED 时 defaultPolicy=inherit 也不注入', () => {
  const decision = decideInheritance({ enabled: true, presetId: UNDETERMINED, defaultPolicy: 'inherit' })
  assert.equal(decision.inherit, false)
  assert.equal(decision.reason, 'undetermined')
})

// ── 3. 重复条目：保守不注入 ───────────────────────────────────────────────

test('同一 preset 出现两条策略时拒绝注入并报告重复数', () => {
  const decision = decideInheritance({
    enabled: true,
    presetId: 'daily-chat',
    entries: [
      { presetId: 'daily-chat', policy: 'inherit' },
      { presetId: 'daily-chat', policy: 'exclude' },
    ],
    defaultPolicy: 'inherit',
  })
  assert.equal(decision.inherit, false)
  assert.equal(decision.reason, 'duplicate-entry')
  assert.equal(decision.duplicateCount, 2)
})

test('validatePolicies 能报出各类非法条目', () => {
  const issues = validatePolicies([
    null,
    { presetId: '', policy: 'inherit' },
    { presetId: 'x', policy: 'maybe' },
    { presetId: 'y', policy: 'inherit', prompt: 123 },
    { presetId: 'z', policy: 'inherit', card: 'nope' },
  ])
  assert.ok(Array.isArray(issues))
  assert.equal(issues.length, 5)
})

// ── 4. 渲染层：畸形角色卡不能抛错，也不能注入垃圾 ─────────────────────────

test('renderPersona 对非对象返回空串', () => {
  for (const value of [null, undefined, 'str', 42, []]) {
    assert.equal(renderPersona(value), '')
  }
})

test('renderPersona 忽略非字符串字段，不抛错', () => {
  const role = { id: 'x', name: 'n', description: 42, personality: { a: 1 }, style: null }
  const text = renderPersona(role)
  assert.equal(typeof text, 'string')
  assert.ok(!text.includes('[object Object]'))
})

test('renderPersona 只注入声明过的字段，creator_notes 不进系统提示词', () => {
  const role = {
    id: 'x',
    name: 'n',
    description: '身份',
    creator_notes: '创作者备注不应注入',
    post_history_instructions: '历史后指令也不注入',
    tags: ['a'],
  }
  const text = renderPersona(role)
  assert.ok(text.includes('身份'))
  assert.ok(!text.includes('创作者备注'))
  assert.ok(!text.includes('历史后指令'))
})

// ── 5. 超长输入：目前不限长，记录现状 ────────────────────────────────────

test('超长 prompt 原样通过（当前不设上限，发布前需决定是否截断）', () => {
  const long = 'あ'.repeat(100_000)
  const config = makeConfig({
    agentPolicies: ref([{ presetId: 'daily-chat', policy: 'exclude', prompt: long }]),
  })
  const provider = providerFor(config)
  const out = provider({})
  assert.equal(out.length, long.length)
})

test('超长角色字段不会让渲染崩溃', () => {
  const role = { id: 'x', name: 'n', description: 'あ'.repeat(200_000) }
  const text = renderPersona(role)
  assert.ok(text.length > 200_000)
})

// ── 6. V2 卡导入：畸形输入返回 null，不能静默产生半张卡 ──────────────────

test('fromV2Card 对非对象返回 null', () => {
  for (const value of [null, 'str', 42, []]) {
    assert.equal(fromV2Card(value), null, String(value))
  }
})

test('fromV2Card 对没有名字的卡返回 null', () => {
  assert.equal(fromV2Card({ description: 'x' }), null)
  assert.equal(fromV2Card({ name: '   ' }), null)
})

test('normalizeRole 对空对象返回 null（缺名字即无效卡）', () => {
  assert.equal(normalizeRole({}), null)
  assert.equal(normalizeRole(null), null)
})

test('normalizeRoles 跳过坏条目并报告原因', () => {
  const result = normalizeRoles([null, 1, 'x', { name: 'ok' }], { makeId: () => 'gen-1' })
  assert.equal(result.roles.length, 1)
  assert.equal(result.roles[0].name, 'ok')
  assert.equal(result.skipped.length, 3)
})

// ── 7. 自定义显示名：只接受合法条目 ──────────────────────────────────────

test('presetTitles 只保留合法条目，非数组回落空', () => {
  const base = {
    enabled: ref(true),
    thinkingStyle: ref('neutral'),
    defaultPolicy: ref('inherit'),
    activeRoleId: ref(''),
    roles: ref([]),
    agentPolicies: ref([]),
    hiddenPresets: ref([]),
    presetOrder: ref([]),
    adminPresets: ref([]),
    migration: ref({}),
  }
  const good = readState({ ...base, presetTitles: ref([{ presetId: 'cordis', title: '创造模式' }]) })
  assert.equal(good.presetTitles.length, 1)
  assert.equal(good.presetTitles[0].title, '创造模式')

  const bad = readState({
    ...base,
    presetTitles: ref([null, { presetId: '', title: 'x' }, { presetId: 'a', title: 42 }, { presetId: 'b', title: 'ok' }]),
  })
  assert.equal(bad.presetTitles.length, 1)
  assert.equal(bad.presetTitles[0].presetId, 'b')

  assert.equal(readState({ ...base, presetTitles: ref('nope') }).presetTitles.length, 0)
})

// ── 8. 专属卡的思考风格：可覆盖全局，缺省跟随 ─────────────────────────────

const CARD = { id: 'x', name: '专属', description: '身份' }

test('专属卡显式 role 时，即使全局是 neutral 也附加角色化思考', () => {
  const config = makeConfig({
    thinkingStyle: ref('neutral'),
    agentPolicies: ref([{ presetId: 'daily-chat', policy: 'exclude', card: CARD, cardThinking: 'role' }]),
  })
  assert.match(providerFor(config)({}), /角色化思考/)
})

test('专属卡显式 neutral 时，即使全局是 role 也不附加', () => {
  const config = makeConfig({
    thinkingStyle: ref('role'),
    agentPolicies: ref([{ presetId: 'daily-chat', policy: 'exclude', card: CARD, cardThinking: 'neutral' }]),
  })
  assert.doesNotMatch(providerFor(config)({}), /角色化思考/)
})

test('专属卡未设 cardThinking 时跟随全局', () => {
  const role = makeConfig({
    thinkingStyle: ref('role'),
    agentPolicies: ref([{ presetId: 'daily-chat', policy: 'exclude', card: CARD }]),
  })
  assert.match(providerFor(role)({}), /角色化思考/)

  const neutral = makeConfig({
    thinkingStyle: ref('neutral'),
    agentPolicies: ref([{ presetId: 'daily-chat', policy: 'exclude', card: CARD }]),
  })
  assert.doesNotMatch(providerFor(neutral)({}), /角色化思考/)
})

test('非法 cardThinking 归一化为跟随全局', () => {
  const decision = decideInheritance({
    enabled: true,
    presetId: 'x',
    entries: [{ presetId: 'x', policy: 'exclude', cardThinking: 'weird' }],
    defaultPolicy: 'inherit',
  })
  assert.equal(decision.cardThinking, '')
})

test('validatePolicies 报出非法 cardThinking', () => {
  const issues = validatePolicies([{ presetId: 'x', policy: 'exclude', cardThinking: 'bad' }])
  assert.ok(Array.isArray(issues))
  assert.ok(issues.some((issue) => issue.reason === 'invalid-cardThinking'))
})
