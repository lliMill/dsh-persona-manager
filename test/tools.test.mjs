import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createToolHandlers } from '../src/tools.js'

/** 桩：记录写入次数与内容，用于断言“不该写的时候一次都没写”。 */
function harness(stateOverrides = {}) {
  const state = {
    enabled: true,
    thinkingStyle: 'neutral',
    defaultPolicy: 'inherit',
    activeRoleId: 'whale',
    roles: [{ id: 'whale', name: '蓝色大肥鱼', description: '海洋系少女', extensionsRaw: '{"v2":{},"internal":{}}' }],
    agentPolicies: [],
    migration: {},
    issues: [],
    ...stateOverrides,
  }
  const writes = []
  const handlers = createToolHandlers({
    readState: () => state,
    write: async (patch) => {
      writes.push(patch)
    },
    now: () => new Date('2026-11-26T00:00:00.000Z'),
  })
  return { handlers, state, writes }
}

// ── upsert ───────────────────────────────────────────────────────────────

test('upsert：空 name → 失败且不写入', async () => {
  const { handlers, writes } = harness()
  const out = await handlers.persona_upsert({ name: '   ' })
  assert.match(out, /name 不能为空/)
  assert.equal(writes.length, 0)
})

test('upsert：roles 类型损坏 → 拒绝且不写入', async () => {
  const { handlers, writes } = harness({
    issues: [{ field: 'roles', expected: 'array', actual: 'string' }],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /类型异常/)
  assert.equal(writes.length, 0, '坏类型不能被当空库覆盖')
})

test('import_v2：roles 类型损坏 → 拒绝且不写入', async () => {
  const { handlers, writes } = harness({
    issues: [{ field: 'roles', expected: 'array', actual: 'object' }],
  })
  const card = { data: { name: 'X', extensions: { dshCosplayManager: { id: 'x' } } } }
  const out = await handlers.persona_import_v2({ cards: JSON.stringify([card]) })
  assert.match(out, /类型异常/)
  assert.equal(writes.length, 0)
})

test('upsert：本地有坏卡 → 失败且不写入', async () => {
  const { handlers, writes } = harness({ roles: [{ id: 'ok', name: 'ok' }, { name: '' }] })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /无效卡/)
  assert.equal(writes.length, 0)
})

test('upsert：正常新建 → 写入一次且包含新卡', async () => {
  const { handlers, writes } = harness()
  const out = await handlers.persona_upsert({ name: '新卡', description: 'd' })
  assert.match(out, /已保存角色/)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].roles.length, 2)
})

// ── import_v2 ────────────────────────────────────────────────────────────

test('import_v2：空 id 的卡被跳过，且不写入', async () => {
  const { handlers, writes } = harness()
  const card = { data: { name: '没有 id 的卡' } }
  const out = JSON.parse(await handlers.persona_import_v2({ cards: JSON.stringify([card]) }))
  assert.equal(out.saved, false)
  assert.deepEqual(out.skipped, [{ index: 0, reason: 'missing-id' }])
  assert.equal(writes.length, 0, '报告未保存时必须一次都没写')
})

test('import_v2：全部是重复卡 → saved:false 且不写入', async () => {
  const { handlers, writes } = harness()
  const card = { data: { name: '蓝色大肥鱼', extensions: { dshCosplayManager: { id: 'whale' } } } }
  const out = JSON.parse(await handlers.persona_import_v2({ cards: JSON.stringify([card]) }))
  assert.equal(out.saved, false)
  assert.equal(writes.length, 0)
})

test('import_v2：正常导入 → 写一次且 added 与写入一致', async () => {
  const { handlers, writes } = harness()
  const card = { data: { name: '新卡', extensions: { dshCosplayManager: { id: 'newbie' } } } }
  const out = JSON.parse(await handlers.persona_import_v2({ cards: JSON.stringify([card]) }))
  assert.equal(out.saved, true)
  assert.deepEqual(out.added, ['newbie'])
  assert.equal(writes.length, 1)
  assert.ok(writes[0].roles.some((r) => r.id === 'newbie'))
})

test('import_v2：本地有坏卡 → 拒绝且不写入', async () => {
  const { handlers, writes } = harness({ roles: [{ name: '' }] })
  const card = { data: { name: '新卡', extensions: { dshCosplayManager: { id: 'n1' } } } }
  const out = await handlers.persona_import_v2({ cards: JSON.stringify([card]) })
  assert.match(out, /导入失败/)
  assert.equal(writes.length, 0)
})

// ── 迁移：预览 token 机制 ─────────────────────────────────────────────────

/** 预览并取回 token。 */
async function previewToken(handlers, args) {
  const out = JSON.parse(await handlers.persona_migrate_preview(args))
  return out.token
}

test('migrate_apply：缺 token → 失败且不写入', async () => {
  const { handlers, writes } = harness()
  const out = await handlers.persona_migrate_apply({})
  assert.match(out, /缺少 token/)
  assert.equal(writes.length, 0)
})

test('migrate_apply：无效 token → 失败且不写入', async () => {
  const { handlers, writes } = harness()
  const out = await handlers.persona_migrate_apply({ token: 'pv-forged' })
  assert.match(out, /无效或已过期/)
  assert.equal(writes.length, 0)
})

test('migrate_apply：写入的是预览结果，而不是提交时重算', async () => {
  const { handlers, writes } = harness({ activeRoleId: '' })
  const token = await previewToken(handlers, {
    sourceRoles: JSON.stringify([{ id: 'extra', name: '额外角色' }]),
    sourceVersion: '0.5.1',
    sourceActiveRole: 'extra',
  })
  // 提交时故意不传任何源参数——若实现依赖重算，结果会不同
  const out = JSON.parse(await handlers.persona_migrate_apply({ token }))
  assert.equal(out.saved, true)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].activeRoleId, 'extra', '必须用预览时的结果')
  assert.ok(writes[0].roles.some((r) => r.id === 'extra'))
  assert.equal(writes[0].migration.version, '0.5.1')
})

test('migrate_apply：预览后本地变化 → 拒绝且不写入', async () => {
  const { handlers, writes, state } = harness({ activeRoleId: '' })
  const token = await previewToken(handlers, {
    sourceRoles: JSON.stringify([{ id: 'extra', name: '额外角色' }]),
  })
  state.activeRoleId = 'changed-after-preview'
  const out = await handlers.persona_migrate_apply({ token })
  assert.match(out, /已变化/)
  assert.equal(writes.length, 0)
})

test('migrate_apply：token 一次性，重复提交被拒', async () => {
  const { handlers, writes } = harness({ activeRoleId: '' })
  const token = await previewToken(handlers, { sourceRoles: JSON.stringify([{ id: 'x', name: 'X' }]) })
  await handlers.persona_migrate_apply({ token })
  const second = await handlers.persona_migrate_apply({ token })
  assert.match(second, /无效或已过期/)
  assert.equal(writes.length, 1, '只写入一次')
})

test('migrate_apply：本地已选角色时保持本地选择（本地优先）', async () => {
  const { handlers, writes } = harness()
  const token = await previewToken(handlers, {
    sourceRoles: JSON.stringify([{ id: 'extra', name: '额外角色' }]),
    sourceActiveRole: 'extra',
  })
  await handlers.persona_migrate_apply({ token })
  assert.equal(writes[0].activeRoleId, 'whale')
})

test('migrate_apply：并发两次提交，最多写入一次', async () => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const writes = []
  const state = {
    enabled: true,
    thinkingStyle: 'neutral',
    defaultPolicy: 'inherit',
    activeRoleId: '',
    roles: [],
    agentPolicies: [],
    migration: {},
  }
  const handlers = createToolHandlers({
    readState: () => state,
    write: async (patch) => {
      writes.push(patch)
      await gate
    },
    now: () => new Date('2026-11-26T00:00:00.000Z'),
  })

  const token = JSON.parse(
    await handlers.persona_migrate_preview({ sourceRoles: JSON.stringify([{ id: 'x', name: 'X' }]) }),
  ).token

  const p1 = handlers.persona_migrate_apply({ token })
  const p2 = handlers.persona_migrate_apply({ token })
  release()
  const [r1, r2] = await Promise.all([p1, p2])

  assert.equal(writes.length, 1, '同一次预览只能写一次')
  const results = [r1, r2].map((r) => (typeof r === 'string' ? r : JSON.stringify(r)))
  assert.equal(results.filter((r) => r.includes('"saved": true') || r.includes('"saved":true')).length, 1)
  assert.ok(results.some((r) => r.includes('无效或已过期')))
})

test('migrate_apply：指纹包含 migration，单独变化也会被拒绝', async () => {
  const { handlers, writes, state } = harness({ activeRoleId: '' })
  const token = await previewToken(handlers, { sourceRoles: JSON.stringify([{ id: 'x', name: 'X' }]) })
  state.migration = { from: 'other', version: '9', at: 'changed' }
  const out = await handlers.persona_migrate_apply({ token })
  assert.match(out, /已变化/)
  assert.equal(writes.length, 0)
})

test('migrate_apply：同长度不同内容不会被误判为相同（无弱哈希碰撞）', async () => {
  // "Aa" 与 "BB" 长度相同，旧实现的 32 位哈希会碰撞
  const { handlers, writes, state } = harness({ activeRoleId: '' })
  state.roles = [{ id: 'whale', name: '蓝色大肥鱼', description: 'Aa', extensionsRaw: '{"v2":{},"internal":{}}' }]
  const token = await previewToken(handlers, { sourceRoles: '[]' })
  state.roles = [{ id: 'whale', name: '蓝色大肥鱼', description: 'BB', extensionsRaw: '{"v2":{},"internal":{}}' }]
  const out = await handlers.persona_migrate_apply({ token })
  assert.match(out, /已变化/)
  assert.equal(writes.length, 0)
})

test('migrate_apply：写入异常后 token 失效，需重新预览', async () => {
  const writes = []
  const state = {
    enabled: true,
    thinkingStyle: 'neutral',
    defaultPolicy: 'inherit',
    activeRoleId: '',
    roles: [],
    agentPolicies: [],
    migration: {},
  }
  const handlers = createToolHandlers({
    readState: () => state,
    write: async (patch) => {
      writes.push(patch)
      throw new Error('disk full')
    },
    now: () => new Date('2026-11-26T00:00:00.000Z'),
  })
  const token = JSON.parse(
    await handlers.persona_migrate_preview({ sourceRoles: JSON.stringify([{ id: 'x', name: 'X' }]) }),
  ).token

  const first = await handlers.persona_migrate_apply({ token })
  assert.match(first, /写入异常/)
  const second = await handlers.persona_migrate_apply({ token })
  assert.match(second, /无效或已过期/)
})

test('migrate_preview：本地有坏卡 → 拒绝预览', async () => {
  const { handlers, writes } = harness({ roles: [{ name: '' }] })
  const out = await handlers.persona_migrate_preview({ sourceRoles: '[]' })
  assert.match(out, /预览失败/)
  assert.equal(writes.length, 0)
})

// ── 其他写入路径 ─────────────────────────────────────────────────────────

test('remove：角色不存在 → 不写入', async () => {
  const { handlers, writes } = harness()
  const out = await handlers.persona_remove({ id: 'ghost' })
  assert.match(out, /未找到/)
  assert.equal(writes.length, 0)
})

test('switch：全局关闭 → 不写入', async () => {
  const { handlers, writes } = harness({ enabled: false })
  const out = await handlers.persona_switch({ id: 'whale' })
  assert.match(out, /未开启/)
  assert.equal(writes.length, 0)
})

test('switch：目标不存在 → 不写入', async () => {
  const { handlers, writes } = harness()
  const out = await handlers.persona_switch({ id: 'ghost' })
  assert.match(out, /未找到/)
  assert.equal(writes.length, 0)
})

test('switch：配置结构性损坏 → 拒绝且不写入', async () => {
  const { handlers, writes } = harness({
    issues: [{ field: 'agentPolicies', expected: 'array', actual: 'object' }],
  })
  const out = await handlers.persona_switch({ id: 'whale' })
  assert.match(out, /切换失败/)
  assert.equal(writes.length, 0)
})

test('switch：本地有坏卡 → 拒绝且不写入', async () => {
  const { handlers, writes } = harness({ roles: [{ id: 'ok', name: 'ok' }, { name: '' }] })
  const out = await handlers.persona_switch({ id: 'ok' })
  assert.match(out, /切换失败/)
  assert.equal(writes.length, 0)
})

test('upsert：修改 A 时，B 的异常字段导致拒绝且不写入', async () => {
  const { handlers, writes } = harness({
    roles: [
      { id: 'a', name: 'A', extensionsRaw: '{"v2":{},"internal":{}}' },
      { id: 'b', name: 'B', description: 42, extensionsRaw: '{"v2":{},"internal":{}}' },
    ],
  })
  const out = await handlers.persona_upsert({ id: 'a', name: 'A2' })
  assert.match(out, /拒绝写入/)
  assert.equal(writes.length, 0, 'B 的异常字段不能被“顺手修好”')
})

test('upsert：B 的 extensionsRaw 损坏 → 拒绝且不写入', async () => {
  const { handlers, writes } = harness({
    roles: [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B', extensionsRaw: '{not-json' },
    ],
  })
  const out = await handlers.persona_upsert({ id: 'a', name: 'A2' })
  assert.match(out, /extensionsRaw/)
  assert.equal(writes.length, 0)
})

test('并发 upsert 被串行化：后一个看到前一个的结果', async () => {
  const state = {
    enabled: true,
    thinkingStyle: 'neutral',
    defaultPolicy: 'inherit',
    activeRoleId: '',
    roles: [],
    agentPolicies: [],
    migration: {},
    issues: [],
  }
  const writes = []
  const handlers = createToolHandlers({
    readState: () => state,
    write: async (patch) => {
      // 可控延迟：模拟写入耗时，暴露并发覆盖
      await new Promise((resolve) => setTimeout(resolve, 5))
      writes.push(patch)
      state.roles = patch.roles
    },
    now: () => new Date('2026-11-26T00:00:00.000Z'),
  })

  await Promise.all([
    handlers.persona_upsert({ name: '第一张' }),
    handlers.persona_upsert({ name: '第二张' }),
  ])

  assert.equal(writes.length, 2)
  assert.equal(state.roles.length, 2, '两次写入必须都保留，不能互相覆盖')
  assert.deepEqual(state.roles.map((r) => r.name).sort(), ['第一张', '第二张'])
})

test('upsert：extensionsRaw 非字符串 → 拒绝且不写入', async () => {
  const { handlers, writes } = harness({
    roles: [{ id: 'b', name: 'B', extensionsRaw: 123 }],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /extensionsRaw/)
  assert.equal(writes.length, 0)
})

test('upsert：extensionsRaw.v2 不是对象 → 拒绝（不能被回落成空）', async () => {
  const { handlers, writes } = harness({
    roles: [{ id: 'b', name: 'B', extensionsRaw: '{"v2":[1],"internal":{}}' }],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /extensionsRaw\.v2/)
  assert.equal(writes.length, 0)
})

test('upsert：extensionsRaw 含未知顶层键 → 拒绝（不能静默丢弃）', async () => {
  const { handlers, writes } = harness({
    roles: [{ id: 'b', name: 'B', extensionsRaw: '{"v2":{},"internal":{},"extra":"keep"}' }],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /未知顶层键/)
  assert.equal(writes.length, 0)
})

test('upsert：id 含前后空白 → 拒绝（避免 trim 后 activeRoleId 失配）', async () => {
  const { handlers, writes } = harness({
    roles: [{ id: ' a ', name: 'A' }],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /id 含前后空白/)
  assert.equal(writes.length, 0)
})

test('upsert：本地卡的顶层 extensions 会被并入 v2，不蒸发', async () => {
  const { handlers, writes } = harness({
    roles: [{ id: 'b', name: 'B', extensions: { important: 'keep' } }],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /已保存/)
  assert.equal(writes.length, 1)
  const b = writes[0].roles.find((r) => r.id === 'b')
  assert.ok(b, 'B 必须仍然存在')
  const raw = JSON.parse(b.extensionsRaw)
  assert.equal(raw.v2.important, 'keep', '顶层 extensions 的内容必须进 v2 层')
})

test('upsert：顶层字段与 extensionsRaw.internal 同名但值不同 → 拒绝', async () => {
  const { handlers, writes } = harness({
    roles: [
      {
        id: 'b',
        name: 'B',
        customField: '顶层值',
        extensionsRaw: '{"v2":{},"internal":{"customField":"另一个值"}}',
      },
    ],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /冲突/)
  assert.equal(writes.length, 0)
})

test('upsert：顶层字段与 internal 同名且值相同 → 允许（无损失）', async () => {
  const { handlers, writes } = harness({
    roles: [
      {
        id: 'b',
        name: 'B',
        customField: '同值',
        extensionsRaw: '{"v2":{},"internal":{"customField":"同值"}}',
      },
    ],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /已保存/)
  assert.equal(writes.length, 1)
})

test('upsert：extensions 与 extensionsRaw.v2 同名不同值 → 拒绝', async () => {
  const { handlers, writes } = harness({
    roles: [
      {
        id: 'b',
        name: 'B',
        extensions: { theme: 'new' },
        extensionsRaw: '{"v2":{"theme":"old"},"internal":{}}',
      },
    ],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /冲突/)
  assert.equal(writes.length, 0)
})

test('upsert：非对象的 extensions → 拒绝', async () => {
  for (const bad of ['string', 42, [1, 2], null]) {
    const { handlers, writes } = harness({
      roles: [{ id: 'b', name: 'B', extensions: bad }],
    })
    const out = await handlers.persona_upsert({ name: '新卡' })
    assert.match(out, /extensions 不是对象/, `输入: ${String(bad)}`)
    assert.equal(writes.length, 0)
  }
})

test('upsert：extensions 与 v2 同名且同值 → 允许', async () => {
  const { handlers, writes } = harness({
    roles: [
      {
        id: 'b',
        name: 'B',
        extensions: { theme: 'same' },
        extensionsRaw: '{"v2":{"theme":"same"},"internal":{}}',
      },
    ],
  })
  const out = await handlers.persona_upsert({ name: '新卡' })
  assert.match(out, /已保存/)
  assert.equal(writes.length, 1)
})

test('list / show 是只读的', async () => {
  const { handlers, writes } = harness()
  await handlers.persona_list()
  await handlers.persona_show({})
  assert.equal(writes.length, 0)
})
