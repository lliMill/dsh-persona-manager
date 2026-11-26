import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  readState,
  findActiveRole,
  resolvePresetId,
  renderPersona,
  createPersonaProvider,
  generateRoleId,
} from '../src/runtime.js'
import { UNDETERMINED, NO_PRESET } from '../src/policy.js'

// ── 测试替身：模拟 schemastery 的 volatile 引用 ────────────────────────────

function ref(value) {
  return { get: () => value }
}

function throwRef(message) {
  return {
    get() {
      throw new Error(message)
    },
  }
}

function makeConfig(overrides = {}) {
  const base = {
    enabled: ref(true),
    thinkingStyle: ref('neutral'),
    defaultPolicy: ref('inherit'),
    activeRoleId: ref('whale'),
    roles: ref([{ id: 'whale', name: '鲸鲸', description: '海洋系少女' }]),
    agentPolicies: ref([]),
    migration: ref({}),
  }
  return { ...base, ...overrides }
}

const AGENT = { session: { header: { agentPreset: 'daily-chat' } } }

function makeProvider(config, { presetId = 'daily-chat', registry = null } = {}) {
  return createPersonaProvider({
    readState: () => readState(config),
    resolvePreset: () => (registry ? resolvePresetId({ registry, agent: AGENT }) : presetId),
    render: renderPersona,
  })
}

// ── readState ────────────────────────────────────────────────────────────

test('readState：每次解包，能看到新值', () => {
  let enabled = false
  const config = makeConfig({ enabled: { get: () => enabled } })
  assert.equal(readState(config).enabled, false)
  enabled = true
  assert.equal(readState(config).enabled, true, '不得缓存')
})

test('readState：读失败抛错（由 provider 兜底）', () => {
  const config = makeConfig({ enabled: throwRef('boom') })
  assert.throws(() => readState(config), /boom/)
})

test('readState：类型错误回落安全默认', () => {
  const config = makeConfig({
    enabled: ref('yes'),
    thinkingStyle: ref('weird'),
    defaultPolicy: ref('nope'),
    roles: ref('not-array'),
    agentPolicies: ref(null),
  })
  const state = readState(config)
  assert.equal(state.enabled, false, '非布尔 → false（fail-closed）')
  assert.equal(state.thinkingStyle, 'neutral')
  assert.equal(state.defaultPolicy, 'inherit')
  assert.deepEqual(state.roles, [])
  assert.deepEqual(state.agentPolicies, [])
})

test('readState：正常空数组不产生 issue', () => {
  const state = readState(makeConfig({ roles: ref([]), agentPolicies: ref([]) }))
  assert.deepEqual(state.issues, [])
  assert.deepEqual(state.roles, [])
})

test('readState：roles / agentPolicies 类型错误记入 issues', () => {
  const state = readState(makeConfig({ roles: ref('bad'), agentPolicies: ref({}) }))
  assert.deepEqual(state.issues, [
    { field: 'roles', expected: 'array', actual: 'string' },
    { field: 'agentPolicies', expected: 'array', actual: 'object' },
  ])
  // 宽容回落仍然保留（provider 靠它 fail-closed）
  assert.deepEqual(state.roles, [])
  assert.deepEqual(state.agentPolicies, [])
})

// ── findActiveRole ───────────────────────────────────────────────────────

test('findActiveRole：命中 / 未命中 / 空 id', () => {
  const state = { activeRoleId: 'whale', roles: [{ id: 'whale' }] }
  assert.equal(findActiveRole(state).id, 'whale')
  assert.equal(findActiveRole({ activeRoleId: 'ghost', roles: [] }), null)
  assert.equal(findActiveRole({ activeRoleId: '', roles: [{ id: 'whale' }] }), null)
})

// ── resolvePresetId ──────────────────────────────────────────────────────

test('resolvePresetId：正常字符串', () => {
  const registry = { presetForSession: () => 'daily-chat' }
  assert.equal(resolvePresetId({ registry, agent: AGENT }), 'daily-chat')
})

test('resolvePresetId：null → NO_PRESET（正常状态，不是异常）', () => {
  const registry = { presetForSession: () => null }
  assert.equal(resolvePresetId({ registry, agent: AGENT }), NO_PRESET)
})

test('resolvePresetId：服务缺失 / 无 session → UNDETERMINED', () => {
  assert.equal(resolvePresetId({ registry: undefined, agent: AGENT }), UNDETERMINED)
  assert.equal(resolvePresetId({ registry: {}, agent: undefined }), UNDETERMINED)
  assert.equal(resolvePresetId({ registry: {}, agent: {} }), UNDETERMINED)
})

test('resolvePresetId：抛错 → UNDETERMINED（不冒泡）', () => {
  const registry = {
    presetForSession() {
      throw new Error('registry down')
    },
  }
  assert.equal(resolvePresetId({ registry, agent: AGENT }), UNDETERMINED)
})

test('resolvePresetId：返回对象时取 id', () => {
  const registry = { presetForSession: () => ({ id: 'cordis', name: 'Cordis' }) }
  assert.equal(resolvePresetId({ registry, agent: AGENT }), 'cordis')
})

test('resolvePresetId：异常形状 → UNDETERMINED（不是 NO_PRESET）', () => {
  for (const bad of [false, 42, {}, [], () => {}, Symbol('x')]) {
    const registry = { presetForSession: () => bad }
    assert.equal(
      resolvePresetId({ registry, agent: AGENT }),
      UNDETERMINED,
      `异常返回值: ${String(bad)}`,
    )
  }
})

test('preset 异常返回值 + 默认 inherit → 仍然不注入（fail-closed）', () => {
  for (const bad of [false, 42, {}]) {
    const registry = { presetForSession: () => bad }
    const provider = createPersonaProvider({
      readState: () => readState(makeConfig({ defaultPolicy: ref('inherit') })),
      resolvePreset: () => resolvePresetId({ registry, agent: AGENT }),
      render: renderPersona,
    })
    assert.equal(provider({ agent: AGENT }), '', `异常返回值 ${String(bad)} 不得导致注入`)
  }
})

// ── renderPersona ────────────────────────────────────────────────────────

test('renderPersona：按顺序拼接非空字段', () => {
  const text = renderPersona({
    id: 'x',
    name: 'X',
    system_prompt: '前置指令',
    description: '身份描述',
    personality: '性格描述',
    style: '',
    rules: '守则',
    behavior: '',
    scenario: '场景',
    mes_example: '示例',
  })
  assert.ok(text.startsWith('前置指令'))
  assert.ok(text.includes('【身份】身份描述'))
  assert.ok(text.includes('【性格】性格描述'))
  assert.ok(text.includes('【守则】守则'))
  assert.ok(text.includes('【示例对话】\n示例'))
  assert.equal(text.includes('【语气】'), false, '空字段不出现')
})

test('renderPersona：thinkingStyle=role 追加角色化思考段', () => {
  const role = { id: 'x', name: 'X', description: 'd' }
  const neutral = renderPersona(role, 'neutral')
  const asRole = renderPersona(role, 'role')
  assert.equal(neutral.includes('角色化思考'), false)
  assert.ok(asRole.includes('角色化思考'))
})

test('renderPersona：空角色 / 非对象返回空串', () => {
  assert.equal(renderPersona(null), '')
  assert.equal(renderPersona({}), '')
  assert.equal(renderPersona('str'), '')
})

// ── provider：三态与 fail-closed ─────────────────────────────────────────

test('provider：全局关闭 → 空串', () => {
  const provider = makeProvider(makeConfig({ enabled: ref(false) }))
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：配置读失败 → 空串（fail-closed）', () => {
  const provider = makeProvider(makeConfig({ enabled: throwRef('cfg broken') }))
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：preset 显式 inherit → 注入', () => {
  const provider = makeProvider(
    makeConfig({ agentPolicies: ref([{ presetId: 'daily-chat', policy: 'inherit' }]) }),
    { presetId: 'daily-chat' },
  )
  assert.ok(provider({ agent: AGENT }).includes('【身份】'))
})

test('provider：preset 显式 exclude → 空串', () => {
  const provider = makeProvider(
    makeConfig({
      defaultPolicy: ref('inherit'),
      agentPolicies: ref([{ presetId: 'dlsite-voice-translator-lite', policy: 'exclude' }]),
    }),
    { presetId: 'dlsite-voice-translator-lite' },
  )
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：未配置 preset 按 defaultPolicy', () => {
  const inherit = makeProvider(makeConfig({ defaultPolicy: ref('inherit') }), { presetId: 'new-preset' })
  const exclude = makeProvider(makeConfig({ defaultPolicy: ref('exclude') }), { presetId: 'new-preset' })
  assert.notEqual(inherit({ agent: AGENT }), '')
  assert.equal(exclude({ agent: AGENT }), '')
})

test('provider：身份不确定 → 空串', () => {
  const provider = makeProvider(makeConfig(), { presetId: UNDETERMINED })
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：NO_PRESET 按默认策略处理', () => {
  const provider = makeProvider(makeConfig({ defaultPolicy: ref('inherit') }), { presetId: NO_PRESET })
  assert.notEqual(provider({ agent: AGENT }), '')
})

test('provider：策略条目拼写错误（exlcude）→ fail-closed，不注入', () => {
  // 这是最关键的反例：若回落成 default 且 defaultPolicy=inherit，就会误注入。
  const provider = makeProvider(
    makeConfig({ agentPolicies: ref([{ presetId: 'daily-chat', policy: 'exlcude' }]) }),
    { presetId: 'daily-chat' },
  )
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：策略条目缺 presetId → fail-closed', () => {
  const provider = makeProvider(
    makeConfig({ agentPolicies: ref([{ policy: 'exclude' }]) }),
    { presetId: 'daily-chat' },
  )
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：defaultPolicy 非法值 → fail-closed', () => {
  const provider = makeProvider(
    makeConfig({ defaultPolicy: ref('inheritt'), agentPolicies: ref([]) }),
    { presetId: 'daily-chat' },
  )
  assert.equal(provider({ agent: AGENT }), '')
})

test('policy 字面量 "default" 视为非法存储值 → fail-closed', () => {
  // 存储层用稀疏表示：恢复默认 = 删除条目，而不是写 'default'。
  // 因此配置里出现该字面量属于脏数据，校验层拒绝（运行时的 normalizePolicy 仍兜底为 default）。
  const provider = makeProvider(
    makeConfig({ agentPolicies: ref([{ presetId: 'x', policy: 'default' }]) }),
    { presetId: 'daily-chat' },
  )
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：agentPolicies 类型异常 → 不注入（即使 defaultPolicy=inherit）', () => {
  // 仅回落成 [] 是不够的：那样会被当成“没有任何排除项”而注入。
  const provider = makeProvider(
    makeConfig({ agentPolicies: ref({}), defaultPolicy: ref('inherit') }),
    { presetId: 'daily-chat' },
  )
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：roles 类型异常 → 不注入', () => {
  const provider = makeProvider(makeConfig({ roles: ref('broken') }), { presetId: 'daily-chat' })
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：配置健康时 issues 为空，正常注入', () => {
  const provider = makeProvider(makeConfig(), { presetId: 'daily-chat' })
  assert.notEqual(provider({ agent: AGENT }), '')
})

test('provider：无激活角色 → 空串', () => {
  const provider = makeProvider(makeConfig({ activeRoleId: ref('') }))
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：激活角色不存在 → 空串', () => {
  const provider = makeProvider(makeConfig({ activeRoleId: ref('ghost') }))
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：渲染抛错 → 空串（不冒泡）', () => {
  const provider = createPersonaProvider({
    readState: () => readState(makeConfig()),
    resolvePreset: () => 'daily-chat',
    render: () => {
      throw new Error('render boom')
    },
  })
  assert.equal(provider({ agent: AGENT }), '')
})

test('provider：resolvePreset 抛错 → 空串', () => {
  const provider = createPersonaProvider({
    readState: () => readState(makeConfig()),
    resolvePreset: () => {
      throw new Error('preset boom')
    },
    render: renderPersona,
  })
  assert.equal(provider({ agent: AGENT }), '')
})

// ── generateRoleId ───────────────────────────────────────────────────────

test('generateRoleId：基础 slug 与去重', () => {
  assert.equal(generateRoleId([], '鲸鲸'), '鲸鲸')
  assert.equal(generateRoleId([], 'Hello World!'), 'hello-world')
  assert.equal(generateRoleId([{ id: 'hello' }], 'Hello'), 'hello-2')
  assert.equal(generateRoleId([{ id: 'hello' }, { id: 'hello-2' }], 'Hello'), 'hello-3')
  assert.equal(generateRoleId([], '!!!'), 'role', '空 slug 回落 role')
})
