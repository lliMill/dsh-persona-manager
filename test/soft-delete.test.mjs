/**
 * soft-delete.test.mjs — 软删除与回收站语义。
 *
 * 动机：persona_remove 是给模型调用的工具，原来的实现是永久删除。
 * 模型理解错一句话就能让一张精心调过的卡消失，且没有任何撤销路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createToolHandlers } from '../src/tools.js'
import { readState, findActiveRole } from '../src/runtime.js'
import { createPersonaProvider, renderPersona } from '../src/runtime.js'

function ref(value) {
  return { get: () => value }
}

const WHALE = { id: 'whale', name: '蓝色大肥鱼', description: '海洋系少女', extensionsRaw: '{"v2":{},"internal":{}}' }
const CAT = { id: 'cat', name: '猫猫', description: '另一只', extensionsRaw: '{"v2":{},"internal":{}}' }

function harness(roles = [WHALE, CAT], overrides = {}) {
  const state = {
    enabled: true,
    thinkingStyle: 'neutral',
    defaultPolicy: 'inherit',
    activeRoleId: 'whale',
    roles,
    agentPolicies: [],
    hiddenPresets: [],
    presetOrder: [],
    adminPresets: [],
    migration: {},
    issues: [],
    ...overrides,
  }
  const writes = []
  const handlers = createToolHandlers({
    readState: () => state,
    write: async (patch) => {
      writes.push(patch)
    },
    now: () => new Date('2026-11-26T12:00:00.000Z'),
  })
  return { handlers, state, writes }
}

test('remove 是软删除：卡片仍在配置里，只是打了时间戳', async () => {
  const { handlers, writes } = harness()
  const out = await handlers.persona_remove({ id: 'cat' })
  assert.match(out, /回收站/)
  assert.equal(writes.length, 1)
  const roles = writes[0].roles
  assert.equal(roles.length, 2, '不能真的删掉数据')
  const cat = roles.find((role) => role.id === 'cat')
  assert.equal(cat.deletedAt, '2026-11-26T12:00:00.000Z')
})

test('删除当前激活角色会同时清空 activeRoleId', async () => {
  const { handlers, writes } = harness()
  await handlers.persona_remove({ id: 'whale' })
  assert.equal(writes[0].activeRoleId, '')
})

test('重复删除回收站里的卡会被拒绝，不会刷新时间戳', async () => {
  const deleted = { ...CAT, deletedAt: '2026-11-20T00:00:00.000Z' }
  const { handlers, writes } = harness([WHALE, deleted])
  const out = await handlers.persona_remove({ id: 'cat' })
  assert.match(out, /已经在回收站/)
  assert.equal(writes.length, 0)
})

test('list 不显示已删除的卡，并提示回收站数量', async () => {
  const deleted = { ...CAT, deletedAt: '2026-11-20T00:00:00.000Z' }
  const { handlers } = harness([WHALE, deleted])
  const out = await handlers.persona_list()
  assert.match(out, /蓝色大肥鱼/)
  assert.doesNotMatch(out, /猫猫/)
  assert.match(out, /回收站里还有 1 张/)
})

test('switch 到回收站里的角色会失败', async () => {
  const deleted = { ...CAT, deletedAt: '2026-11-20T00:00:00.000Z' }
  const { handlers, writes } = harness([WHALE, deleted])
  const out = await handlers.persona_switch({ id: 'cat' })
  assert.match(out, /未找到角色/)
  assert.equal(writes.length, 0)
})

test('show 对回收站里的卡给出明确说明而不是当作不存在', async () => {
  const deleted = { ...CAT, deletedAt: '2026-11-20T00:00:00.000Z' }
  const { handlers } = harness([WHALE, deleted])
  const out = await handlers.persona_show({ id: 'cat' })
  assert.match(out, /回收站/)
})

test('upsert 同 id 会恢复已删除的卡', async () => {
  const deleted = { ...CAT, deletedAt: '2026-11-20T00:00:00.000Z' }
  const { handlers, writes } = harness([WHALE, deleted])
  const out = await handlers.persona_upsert({ id: 'cat', name: '猫猫回来了' })
  assert.match(out, /已保存/)
  const cat = writes[0].roles.find((role) => role.id === 'cat')
  assert.equal(cat.deletedAt, '')
  assert.equal(cat.name, '猫猫回来了')
})

test('findActiveRole 对回收站里的激活角色返回 null', () => {
  const state = readState({
    enabled: ref(true),
    activeRoleId: ref('cat'),
    roles: ref([WHALE, { ...CAT, deletedAt: '2026-11-20T00:00:00.000Z' }]),
    agentPolicies: ref([]),
    hiddenPresets: ref([]),
    presetOrder: ref([]),
    adminPresets: ref([]),
    migration: ref({}),
  })
  assert.equal(findActiveRole(state), null)
})

test('激活角色被软删除后，provider 不再注入它', () => {
  const config = {
    enabled: ref(true),
    thinkingStyle: ref('neutral'),
    defaultPolicy: ref('inherit'),
    activeRoleId: ref('cat'),
    roles: ref([WHALE, { ...CAT, deletedAt: '2026-11-20T00:00:00.000Z' }]),
    agentPolicies: ref([]),
    hiddenPresets: ref([]),
    presetOrder: ref([]),
    adminPresets: ref([]),
    migration: ref({}),
  }
  const provider = createPersonaProvider({
    readState: () => readState(config),
    resolvePreset: () => 'daily-chat',
    render: renderPersona,
  })
  assert.equal(provider({}), '')
})
