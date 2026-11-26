import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseExtensionsRaw,
  stringifyExtensionsRaw,
  emptyExtensionsRaw,
  normalizeRole,
  normalizeRoles,
  fromV2Card,
  toV2Card,
  readExtensionBlock,
  EXT_KEY,
  LEGACY_EXT_KEY,
} from '../src/store.js'

// ── extensionsRaw 读写 ───────────────────────────────────────────────────

test('parseExtensionsRaw：合法 JSON 正常解析', () => {
  const r = parseExtensionsRaw('{"v2":{"foo":"bar"},"internal":{"custom":1}}')
  assert.deepEqual(r, { v2: { foo: 'bar' }, internal: { custom: 1 } })
})

test('parseExtensionsRaw：非法输入一律回落空结构，不抛错', () => {
  for (const bad of ['', '   ', 'not json', '[]', 'null', '42', undefined, null, {}, []]) {
    assert.deepEqual(parseExtensionsRaw(bad), emptyExtensionsRaw(), `输入: ${String(bad)}`)
  }
})

test('parseExtensionsRaw：缺层补空对象', () => {
  assert.deepEqual(parseExtensionsRaw('{"v2":{"a":1}}'), { v2: { a: 1 }, internal: {} })
  assert.deepEqual(parseExtensionsRaw('{"internal":{"b":2}}'), { v2: {}, internal: { b: 2 } })
})

test('stringifyExtensionsRaw：始终输出双层结构', () => {
  assert.equal(stringifyExtensionsRaw({}), '{"v2":{},"internal":{}}')
  assert.equal(stringifyExtensionsRaw(null), '{"v2":{},"internal":{}}')
  const parsed = JSON.parse(stringifyExtensionsRaw({ v2: { x: 1 }, internal: { y: 2 } }))
  assert.deepEqual(parsed, { v2: { x: 1 }, internal: { y: 2 } })
})

// ── 单卡规整 ─────────────────────────────────────────────────────────────

test('normalizeRole：缺 name 返回 null（跳过语义）', () => {
  assert.equal(normalizeRole({ id: 'a' }), null)
  assert.equal(normalizeRole({ name: '   ' }), null)
  assert.equal(normalizeRole(null), null)
  assert.equal(normalizeRole('nope'), null)
})

test('normalizeRole：缺 id 时用 makeId 生成', () => {
  const role = normalizeRole({ name: '蓝色大肥鱼' }, { makeId: (name) => `role-${name.length}` })
  assert.equal(role.id, 'role-5')
})

test('normalizeRole：类型错误字段回落为空值而不是崩', () => {
  const role = normalizeRole({ name: 'x', tags: 'not-array', description: 42, id: 'i' })
  assert.deepEqual(role.tags, [])
  assert.equal(role.description, '')
})

// ★ 迁移路径关键：未知顶层字段必须进 internal，不能静默丢
test('normalizeRole：未知顶层字段收进 internal', () => {
  const role = normalizeRole({ id: 'x', name: 'X', customField: 1, another: { deep: [1] } })
  const raw = parseExtensionsRaw(role.extensionsRaw)
  assert.deepEqual(raw.internal, { customField: 1, another: { deep: [1] } })
  assert.deepEqual(raw.v2, {})
})

test('normalizeRole：已存在于 internal 的同名键不被覆盖', () => {
  const role = normalizeRole({
    id: 'x',
    name: 'X',
    customField: '顶层值',
    extensionsRaw: stringifyExtensionsRaw({ v2: {}, internal: { customField: '保留值' } }),
  })
  assert.equal(parseExtensionsRaw(role.extensionsRaw).internal.customField, '保留值')
})

test('normalizeRole：extensions 键不被当作未知字段收进 internal', () => {
  const role = normalizeRole({ id: 'x', name: 'X', extensions: { foo: 1 } })
  assert.deepEqual(parseExtensionsRaw(role.extensionsRaw).internal, {})
})

// ── 数组规整 ─────────────────────────────────────────────────────────────

test('normalizeRoles：坏卡与重复 id 跳过，并给出原因', () => {
  const { roles, skipped } = normalizeRoles([
    { id: 'a', name: 'A' },
    { id: 'a', name: 'A-dup' },
    { name: '' },
    { id: 'b', name: 'B' },
    null,
    { name: 'no-id' },
  ])
  assert.deepEqual(roles.map((r) => r.id), ['a', 'b'])
  assert.deepEqual(skipped, [
    { index: 1, reason: 'duplicate-id' },
    { index: 2, reason: 'invalid-card' },
    { index: 4, reason: 'invalid-card' },
    { index: 5, reason: 'missing-id' },
  ])
})

test('normalizeRoles：未知字段在数组路径同样保真', () => {
  const { roles } = normalizeRoles([{ id: 'z', name: 'Z', customField: 'keep' }])
  assert.deepEqual(parseExtensionsRaw(roles[0].extensionsRaw).internal, { customField: 'keep' })
})

// ── V2 导入 ──────────────────────────────────────────────────────────────

const SAMPLE_V2 = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: '蓝色大肥鱼',
    description: '海洋系少女',
    personality: '傲娇',
    scenario: '日常',
    first_mes: '嗨',
    mes_example: '……',
    system_prompt: '你是蓝色大肥鱼',
    post_history_instructions: '',
    creator_notes: '备注',
    character_version: '1.0',
    creator: 'me',
    tags: ['a', 'b'],
    extensions: {
      [EXT_KEY]: { id: 'whale', emoji: '🐋', style: '软糯', rules: '规矩', behavior: '蹭蹭' },
      unknownExt: { deep: [1, 2] },
    },
    customTopField: 'top-secret',
  },
}

test('fromV2Card：标准字段与插件块正确映射', () => {
  const role = fromV2Card(SAMPLE_V2)
  assert.equal(role.id, 'whale')
  assert.equal(role.name, '蓝色大肥鱼')
  assert.equal(role.emoji, '🐋')
  assert.equal(role.style, '软糯')
  assert.equal(role.rules, '规矩')
  assert.equal(role.behavior, '蹭蹭')
  assert.deepEqual(role.tags, ['a', 'b'])
})

test('fromV2Card：未知 V2 扩展键进 v2 层，data 顶层未知字段进 internal 层', () => {
  const role = fromV2Card(SAMPLE_V2)
  const raw = parseExtensionsRaw(role.extensionsRaw)
  assert.deepEqual(raw.v2, { unknownExt: { deep: [1, 2] } })
  assert.deepEqual(raw.internal, { customTopField: 'top-secret' })
  assert.equal(EXT_KEY in raw.v2, false, '插件块自身不应留在 v2 层')
})

test('fromV2Card：只有旧键时，其未识别字段进 v2 层而不是丢掉', () => {
  const legacy = {
    data: {
      name: '旧卡',
      extensions: {
        [LEGACY_EXT_KEY]: { id: 'old', style: '旧风格', legacyOnly: 'v1 数据' },
      },
    },
  }
  const role = fromV2Card(legacy)
  assert.equal(role.id, 'old')
  assert.equal(role.style, '旧风格')
  const raw = parseExtensionsRaw(role.extensionsRaw)
  assert.deepEqual(raw.v2, { legacyOnly: 'v1 数据' })
})

test('fromV2Card：新旧键并存时，未被选中的旧块并入 v2 不丢弃', () => {
  const both = {
    data: {
      name: '并存',
      extensions: {
        [EXT_KEY]: { id: 'new-id', style: '新', extraNew: 1 },
        [LEGACY_EXT_KEY]: { id: 'old-id', style: '旧', oldOnly: 2 },
      },
    },
  }
  const role = fromV2Card(both)
  assert.equal(role.id, 'new-id', '新键优先')
  const raw = parseExtensionsRaw(role.extensionsRaw)
  assert.equal(raw.v2.extraNew, 1, '选中块里的未识别键进 v2')
  assert.equal(raw.v2.oldOnly, 2, '未选中的旧块整体并入 v2')
})

test('fromV2Card：接受裸 data 对象', () => {
  const role = fromV2Card({ name: '裸卡', description: 'd', extensions: {} })
  assert.equal(role.name, '裸卡')
  assert.equal(role.description, 'd')
})

// ── V2 导出 ──────────────────────────────────────────────────────────────

test('toV2Card：结构正确，且只写 dshCosplayManager', () => {
  const card = toV2Card(fromV2Card(SAMPLE_V2))
  assert.equal(card.spec, 'chara_card_v2')
  assert.equal(card.spec_version, '2.0')
  assert.equal(card.data.name, '蓝色大肥鱼')
  assert.ok(card.data.extensions[EXT_KEY])
  assert.equal(LEGACY_EXT_KEY in card.data.extensions, false)
})

test('toV2Card：未知扩展回原位（v2 → extensions，internal → data 顶层）', () => {
  const card = toV2Card(fromV2Card(SAMPLE_V2))
  assert.deepEqual(card.data.extensions.unknownExt, { deep: [1, 2] })
  assert.equal(card.data.customTopField, 'top-secret')
  assert.equal('customTopField' in card.data.extensions, false, 'internal 字段不得混进 extensions')
})

test('toV2Card：internal 不得覆盖标准字段', () => {
  const role = normalizeRole({
    id: 'x',
    name: 'X',
    description: '标准值',
    extensionsRaw: stringifyExtensionsRaw({ v2: {}, internal: { description: '恶意覆盖' } }),
  })
  assert.equal(toV2Card(role).data.description, '标准值')
})

// ★ 固定一个既有行为：data.id 会进 internal，导出时回到 data 顶层
test('data.id 归属：进 internal 并在导出时回到 data 顶层', () => {
  const role = fromV2Card({
    data: { name: '有 data.id 的卡', id: 'data-level-id', extensions: { [EXT_KEY]: { id: 'plugin-id' } } },
  })
  assert.equal(role.id, 'plugin-id', '内部 id 以插件块为准')
  assert.equal(parseExtensionsRaw(role.extensionsRaw).internal.id, 'data-level-id')
  assert.equal(toV2Card(role).data.id, 'data-level-id')
})

// ── Round-trip（DESIGN §8.8） ────────────────────────────────────────────

test('round-trip：导入→导出→再导入，标准字段与两层未知字段全部无损', () => {
  const first = fromV2Card(SAMPLE_V2)
  const second = fromV2Card(toV2Card(first))
  assert.deepEqual(second, first)
  assert.equal(second.name, '蓝色大肥鱼')
  assert.equal(second.style, '软糯')
  assert.deepEqual(parseExtensionsRaw(second.extensionsRaw).v2, { unknownExt: { deep: [1, 2] } })
  assert.deepEqual(parseExtensionsRaw(second.extensionsRaw).internal, { customTopField: 'top-secret' })
})

test('round-trip：二次导出幂等', () => {
  const once = toV2Card(fromV2Card(SAMPLE_V2))
  assert.deepEqual(toV2Card(fromV2Card(once)), once)
})

test('round-trip：中文、引号、反斜杠、换行不丢失', () => {
  const tricky = {
    data: {
      name: '蓝色大肥鱼 🐋',
      description: '含"双引号"和\\反斜杠\n以及换行',
      extensions: { [EXT_KEY]: { id: 't' }, odd: '值 "quoted" \\ slash' },
      customTop: { nested: { deep: [null, true, 3.5] } },
    },
  }
  const once = fromV2Card(tricky)
  const twice = fromV2Card(toV2Card(once))
  assert.deepEqual(twice, once)
  assert.equal(twice.description, '含"双引号"和\\反斜杠\n以及换行')
})

test('round-trip：迁移路径（裸角色卡）也保真', () => {
  // 模拟原插件 config 里的 roles[]：没有 spec/data 包装，直接是角色卡对象
  const fromOriginalConfig = {
    id: 'blue-fat-whale',
    name: '蓝色大肥鱼',
    style: '软糯',
    customField: '原插件自定义数据',
  }
  const { roles } = normalizeRoles([fromOriginalConfig])
  const card = toV2Card(roles[0])
  const back = fromV2Card(card)
  assert.deepEqual(back, roles[0])
  assert.equal(card.data.customField, '原插件自定义数据')
})

// ── 扩展块冲突与异常形态（固定当前行为） ─────────────────────────────────

test('同名冲突：extensions 里的 style 与插件块 style 并存，各归其位', () => {
  const card = {
    data: {
      name: '冲突卡',
      extensions: {
        style: '来自 extensions 的 style',
        [EXT_KEY]: { id: 'c1', style: '插件块 style' },
      },
    },
  }
  const role = fromV2Card(card)
  assert.equal(role.style, '插件块 style', '内部字段取插件块')
  const raw = parseExtensionsRaw(role.extensionsRaw)
  assert.equal(raw.v2.style, '来自 extensions 的 style', 'v2 层保留 extensions 原值')
})

test('旧块字段整体并入 v2（含 id），不丢但会出现在 extensions 顶层', () => {
  const card = {
    data: {
      name: '双块',
      extensions: {
        [EXT_KEY]: { id: 'new-id' },
        [LEGACY_EXT_KEY]: { id: 'old-id', legacyStyle: '旧' },
      },
    },
  }
  const role = fromV2Card(card)
  const raw = parseExtensionsRaw(role.extensionsRaw)
  assert.equal(raw.v2.id, 'old-id', '旧块 id 作为未知扩展保留')
  assert.equal(raw.v2.legacyStyle, '旧')
  assert.equal(role.id, 'new-id', '内部 id 仍以新块为准')
})

test('插件块里的标准字段不得覆盖 data 顶层值', () => {
  const card = {
    data: {
      name: '覆盖测试',
      description: '标准描述',
      personality: '标准性格',
      extensions: {
        [EXT_KEY]: { id: 'x', description: '恶意覆盖', personality: '恶意性格' },
      },
    },
  }
  const role = fromV2Card(card)
  assert.equal(role.description, '标准描述', 'description 只能来自 data')
  assert.equal(role.personality, '标准性格', 'personality 只能来自 data')
  const raw = parseExtensionsRaw(role.extensionsRaw)
  assert.equal(raw.v2.description, '恶意覆盖', '插件块里的未知键仍按扩展保留')
})

test('插件块允许覆盖的字段正常生效（id/emoji/style/rules/behavior）', () => {
  const card = {
    data: {
      name: 'x',
      emoji: '旧',
      style: '旧',
      extensions: { [EXT_KEY]: { id: 'x', emoji: '🐋', style: '新' } },
    },
  }
  const role = fromV2Card(card)
  assert.equal(role.emoji, '🐋')
  assert.equal(role.style, '新')
})

test('非对象插件块被忽略，不抛错、不影响其他字段', () => {
  for (const weird of ['not-an-object', 42, [], null, true]) {
    const card = {
      data: {
        name: '怪块',
        description: '本体',
        extensions: { [EXT_KEY]: weird, keepMe: 1 },
      },
    }
    const role = fromV2Card(card)
    assert.ok(role, `块为 ${String(weird)} 时仍应得到角色`)
    assert.equal(role.name, '怪块')
    const raw = parseExtensionsRaw(role.extensionsRaw)
    assert.equal(raw.v2.keepMe, 1, '其他扩展不受影响')
    assert.equal(EXT_KEY in raw.v2, false, '非对象插件块不会进 v2')
  }
})

// ── 容错 ────────────────────────────────────────────────────────────────

test('fromV2Card：脏数据返回 null 而不抛错', () => {
  for (const bad of [null, undefined, 1, 'str', [], { data: [] }, {}]) {
    assert.equal(fromV2Card(bad), null, `输入: ${JSON.stringify(bad)}`)
  }
})

test('readExtensionBlock：返回键名但不修改', () => {
  const role = fromV2Card(SAMPLE_V2)
  const info = readExtensionBlock(role)
  assert.deepEqual(info.v2Keys, ['unknownExt'])
  assert.deepEqual(info.internalKeys, ['customTopField'])
})
