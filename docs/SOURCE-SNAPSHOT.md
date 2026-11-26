# 源码快照（2026-11-26 第四轮修订）

> 单文件汇总。各段之间以 `---` 分隔，标题即文件路径。


---

## `src/policy.js`

```js
/**
 * policy.js — 三态继承决策（纯函数，零依赖）。
 *
 * 三态语义：
 *   - 不配置（缺省）  → 遵循 defaultPolicy
 *   - 'inherit'      → 无视 defaultPolicy，注入
 *   - 'exclude'      → 无视 defaultPolicy，不注入
 *
 * 决策顺序（先命中先返回）：
 *   1. 全局开关关闭        → 不注入
 *   2. preset 身份无法确定  → 不注入（fail-closed）
 *   3. 重复条目            → 不注入（保守，安全优先）
 *   4. 显式 exclude        → 不注入
 *   5. 显式 inherit        → 注入
 *   6. 其余                → 按 defaultPolicy
 */

/** preset 身份无法确定（服务缺失、session 不可读等异常）。 */
export const UNDETERMINED = Symbol('undetermined')

/** 已知"没有 preset"——这是正常状态，不是异常。 */
export const NO_PRESET = '(no-preset)'

export const POLICY_DEFAULT = 'default'
export const POLICY_INHERIT = 'inherit'
export const POLICY_EXCLUDE = 'exclude'

/** 把任意输入规整为三态之一，未知值一律视为 default。 */
export function normalizePolicy(value) {
  if (value === POLICY_INHERIT) return POLICY_INHERIT
  if (value === POLICY_EXCLUDE) return POLICY_EXCLUDE
  return POLICY_DEFAULT
}

/** 规整 defaultPolicy：只接受 inherit / exclude，其余回落到 inherit。 */
export function normalizeDefaultPolicy(value) {
  return value === 'exclude' ? 'exclude' : 'inherit'
}

/**
 * 校验层允许的策略值：**只有 inherit / exclude**。
 *
 * `'default'` 在运行时语义上是"不覆盖"，但存储层采用稀疏表示——恢复默认是**删除条目**，
 * 而不是写入字面量。因此配置里出现 `'default'` 属于非法数据，校验层拒绝；
 * 运行时的 normalizePolicy 仍把它当作 default 兜底（宽容读、严格写）。
 */
const VALID_POLICIES = new Set([POLICY_INHERIT, POLICY_EXCLUDE])

/**
 * 校验显式策略表。返回问题列表，或 null 表示全部合法。
 *
 * 关键区分：
 *   - **没有条目** → 合法（按默认策略走）
 *   - **有条目但内容非法**（拼错的 policy、缺 presetId）→ 非法，必须 fail-closed
 *
 * 后者若只回落默认值，`defaultPolicy=inherit` 时就会误注入。
 */
export function validatePolicies(entries) {
  if (!Array.isArray(entries)) return null
  const issues = []
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push({ index, reason: 'not-object' })
      continue
    }
    if (typeof entry.presetId !== 'string' || entry.presetId === '') {
      issues.push({ index, reason: 'invalid-presetId', actual: typeof entry.presetId })
    }
    if (!VALID_POLICIES.has(entry.policy)) {
      issues.push({ index, reason: 'invalid-policy', actual: String(entry.policy) })
    }
  }
  return issues.length > 0 ? issues : null
}

/** 校验 defaultPolicy 是否合法（只接受 inherit / exclude）。 */
export function isValidDefaultPolicy(value) {
  return value === 'inherit' || value === 'exclude'
}

/**
 * 计算某 preset 是否继承全局人格。
 *
 * @param {object} input
 * @param {boolean} input.enabled          全局开关
 * @param {string|symbol} input.presetId   preset id / NO_PRESET / UNDETERMINED
 * @param {Array<{presetId: string, policy: string}>} [input.entries] 显式覆盖表（稀疏）
 * @param {'inherit'|'exclude'} [input.defaultPolicy] 全局默认策略
 * @returns {{inherit: boolean, reason: string, duplicateCount?: number}}
 */
export function decideInheritance(input = {}) {
  const { enabled, presetId, entries = [], defaultPolicy = 'inherit' } = input

  if (enabled !== true) return { inherit: false, reason: 'disabled' }
  if (presetId === UNDETERMINED || presetId === undefined || presetId === null) {
    return { inherit: false, reason: 'undetermined' }
  }

  const list = Array.isArray(entries) ? entries : []
  const matches = list.filter((entry) => entry && typeof entry === 'object' && entry.presetId === presetId)

  // 重复条目属于配置异常：保守不注入，并把异常数量带出去供诊断。
  if (matches.length > 1) {
    return { inherit: false, reason: 'duplicate-entry', duplicateCount: matches.length }
  }

  const policy = matches.length === 1 ? normalizePolicy(matches[0].policy) : POLICY_DEFAULT

  if (policy === POLICY_EXCLUDE) return { inherit: false, reason: 'explicit-exclude' }
  if (policy === POLICY_INHERIT) return { inherit: true, reason: 'explicit-inherit' }

  return normalizeDefaultPolicy(defaultPolicy) === 'inherit'
    ? { inherit: true, reason: 'default-inherit' }
    : { inherit: false, reason: 'default-exclude' }
}

/**
 * 稀疏写入辅助：设置某 preset 的三态。
 * policy 为 'default' 时删除该条目（恢复默认），而不是写入字面量。
 */
export function setPolicy(entries, presetId, policy) {
  const list = (Array.isArray(entries) ? entries : []).filter(
    (entry) => entry && typeof entry === 'object' && entry.presetId !== presetId,
  )
  const normalized = normalizePolicy(policy)
  if (normalized === POLICY_DEFAULT) return list
  return [...list, { presetId, policy: normalized }]
}

/** 批量设置：对多个 presetId 应用同一策略。 */
export function setPolicies(entries, presetIds, policy) {
  return (Array.isArray(presetIds) ? presetIds : []).reduce(
    (acc, presetId) => setPolicy(acc, presetId, policy),
    Array.isArray(entries) ? entries : [],
  )
}

/** 恢复默认：清空全部显式覆盖。 */
export function resetPolicies() {
  return []
}
```

---

## `src/store.js`

```js
/**
 * store.js — 角色卡纯函数：规整、SillyTavern V2 编解码、未知字段保真。
 *
 * 零依赖、纯函数，可在 Node 里直接单测。
 *
 * 三个层次（DESIGN §5.2.1 / §8.4）：
 *   内部存储   { id, name, emoji, style, rules, behavior, …标准字段, extensionsRaw }
 *   V2 导出    { spec:'chara_card_v2', spec_version:'2.0', data: { …标准字段, …internal 键, extensions } }
 *   V2 导入    反向；extensions.dshCosplayManager 优先，回落 extensions.dshCosplay
 *
 * extensionsRaw 是**字符串**（对象字段在 settings.update 下无法清空，见 STAGE2-PROBE §9.9），
 * 内容是 JSON：{"v2":{…V2 extensions 未知键…},"internal":{…data 顶层未知键…}}。
 */

/** V2 标准字段 + 本插件已知字段。其余一律视为“未知”，必须保真。 */
export const KNOWN_ROLE_FIELDS = [
  'id', 'name', 'emoji',
  'description', 'personality', 'scenario', 'first_mes', 'mes_example',
  'system_prompt', 'post_history_instructions', 'creator_notes',
  'character_version', 'creator', 'tags',
  'style', 'rules', 'behavior',
  'extensionsRaw',
]

/** V2 输出时放进 data 顶层、且属于标准字段的那部分。 */
const V2_STANDARD_FIELDS = [
  'description', 'personality', 'scenario', 'first_mes', 'mes_example',
  'system_prompt', 'post_history_instructions', 'creator_notes',
  'character_version', 'creator', 'tags',
]

/** 插件扩展块里携带的字段。 */
const PLUGIN_EXTENSION_FIELDS = ['id', 'emoji', 'style', 'rules', 'behavior']

/** 插件扩展块里可能出现的全部已知键（含 name，用于识别块内未知键）。 */
const PLUGIN_BLOCK_KNOWN = new Set([...PLUGIN_EXTENSION_FIELDS, 'name'])

/** 扩展块键名。 */
export const EXT_KEY = 'dshCosplayManager'
export const LEGACY_EXT_KEY = 'dshCosplay'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value) {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []
}

/** 空的 extensionsRaw 结构。 */
export function emptyExtensionsRaw() {
  return { v2: {}, internal: {} }
}

/**
 * 解析 extensionsRaw 字符串。任何异常都回落为空结构，绝不抛错。
 * @param {unknown} value 存储值（应是 JSON 字符串）
 * @returns {{v2: object, internal: object}}
 */
export function parseExtensionsRaw(value) {
  if (typeof value !== 'string' || value.trim() === '') return emptyExtensionsRaw()
  let parsed
  try {
    parsed = JSON.parse(value)
  } catch {
    return emptyExtensionsRaw()
  }
  if (!isPlainObject(parsed)) return emptyExtensionsRaw()
  return {
    v2: isPlainObject(parsed.v2) ? { ...parsed.v2 } : {},
    internal: isPlainObject(parsed.internal) ? { ...parsed.internal } : {},
  }
}

/** 序列化为标准形态；两层始终存在。 */
export function stringifyExtensionsRaw(raw) {
  const v2 = isPlainObject(raw?.v2) ? raw.v2 : {}
  const internal = isPlainObject(raw?.internal) ? raw.internal : {}
  return JSON.stringify({ v2, internal })
}

/**
 * 规整单张角色卡。缺 id/name 或类型完全错误 → 返回 null（调用方跳过）。
 *
 * **未知顶层字段保真**：任何不在 KNOWN_ROLE_FIELDS 里的键（`extensions` 除外）
 * 会被收进 `extensionsRaw.internal`，已有同名键不覆盖。这条是迁移路径不丢数据的前提——
 * 原插件 config 里的角色卡直接交给本函数也不会蒸发自定义字段。
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {(name: string) => string} [options.makeId] 缺 id 时的生成器
 */
export function normalizeRole(raw, options = {}) {
  if (!isPlainObject(raw)) return null
  const name = asString(raw.name).trim()
  if (name === '') return null

  const id =
    asString(raw.id).trim() !== ''
      ? asString(raw.id).trim()
      : typeof options.makeId === 'function'
        ? options.makeId(name)
        : ''

  // 收拢未知顶层字段：不覆盖 extensionsRaw 里已有的同名键。
  // 顶层 `extensions` 不是未知字段，而是 V2 扩展块的另一种写法——并入 v2 层，避免蒸发。
  const ext = parseExtensionsRaw(raw.extensionsRaw)
  for (const [key, value] of Object.entries(raw)) {
    if (KNOWN_ROLE_FIELDS.includes(key)) continue
    if (key === 'extensions') {
      if (isPlainObject(value)) {
        for (const [subKey, subValue] of Object.entries(value)) {
          if (!Object.hasOwn(ext.v2, subKey)) ext.v2[subKey] = subValue
        }
      }
      continue
    }
    if (!Object.hasOwn(ext.internal, key)) ext.internal[key] = value
  }

  return {
    id,
    name,
    emoji: asString(raw.emoji),
    description: asString(raw.description),
    personality: asString(raw.personality),
    scenario: asString(raw.scenario),
    first_mes: asString(raw.first_mes),
    mes_example: asString(raw.mes_example),
    system_prompt: asString(raw.system_prompt),
    post_history_instructions: asString(raw.post_history_instructions),
    creator_notes: asString(raw.creator_notes),
    character_version: asString(raw.character_version),
    creator: asString(raw.creator),
    tags: asStringArray(raw.tags),
    style: asString(raw.style),
    rules: asString(raw.rules),
    behavior: asString(raw.behavior),
    extensionsRaw: stringifyExtensionsRaw(ext),
  }
}

/**
 * 规整角色数组：坏卡跳过，不抛错；同 id 只保留第一张。
 * @returns {{roles: object[], skipped: Array<{index: number, reason: string}>}}
 */
export function normalizeRoles(list, options = {}) {
  if (!Array.isArray(list)) return { roles: [], skipped: [] }
  const seen = new Set()
  const roles = []
  const skipped = []
  list.forEach((item, index) => {
    const role = normalizeRole(item, options)
    if (role === null) {
      skipped.push({ index, reason: 'invalid-card' })
      return
    }
    if (role.id === '') {
      skipped.push({ index, reason: 'missing-id' })
      return
    }
    if (seen.has(role.id)) {
      skipped.push({ index, reason: 'duplicate-id' })
      return
    }
    seen.add(role.id)
    roles.push(role)
  })
  return { roles, skipped }
}

/**
 * SillyTavern V2 JSON → 内部角色卡。
 * 接受完整 V2 卡（含 data）或裸 data 对象。
 *
 * 未知字段的归属：
 *   - `extensions` 里除插件块外的键                → v2 层
 *   - 未选中的插件块（新旧键并存时）                → **逐项**并入 v2 层（同名保留先出现的值）
 *   - 选中插件块里未识别的键                        → v2 层
 *   - data 顶层的未知键                            → internal 层（经 normalizeRole 补充）
 *
 * 已知边界（不承诺"完全无损"）：
 *   - v2 层是扁平结构，不保留"某键原本来自哪个插件块"
 *   - 同名键碰撞时保留先出现的值，后出现的被跳过
 *
 * @param {unknown} card
 * @param {object} [options] 透传 normalizeRole 的 makeId
 * @returns {object|null}
 */
export function fromV2Card(card, options = {}) {
  if (!isPlainObject(card)) return null
  const data = isPlainObject(card.data) ? card.data : card
  if (!isPlainObject(data)) return null

  const extensions = isPlainObject(data.extensions) ? data.extensions : {}
  const newBlock = isPlainObject(extensions[EXT_KEY]) ? extensions[EXT_KEY] : null
  const oldBlock = isPlainObject(extensions[LEGACY_EXT_KEY]) ? extensions[LEGACY_EXT_KEY] : null
  const activeBlock = newBlock ?? oldBlock ?? {}

  // v2 层：extensions 里除两个插件块外的全部键
  const v2 = {}
  for (const [key, value] of Object.entries(extensions)) {
    if (key === EXT_KEY || key === LEGACY_EXT_KEY) continue
    v2[key] = value
  }

  // 两个块并存时，未被选中的旧块**逐项**并入 v2（同名键保留 v2 里先出现的值）。
  // 注意：这是扁平化，不保留“这些键原本属于旧块”的层级信息——保真范围见 §5.2.1 的边界表。
  const inactiveBlock = newBlock !== null && oldBlock !== null ? oldBlock : null
  if (inactiveBlock !== null) {
    for (const [key, value] of Object.entries(inactiveBlock)) {
      if (!Object.hasOwn(v2, key)) v2[key] = value
    }
  }

  // 选中块里未识别的键也进 v2（它们本来就属于 extensions 层）
  for (const [key, value] of Object.entries(activeBlock)) {
    if (PLUGIN_BLOCK_KNOWN.has(key)) continue
    if (!Object.hasOwn(v2, key)) v2[key] = value
  }

  // data 顶层交给 normalizeRole 时先摘掉 extensions：
  // 它已经在上面的 v2 逻辑里处理过，再传一次会把插件块键并进 v2。
  const { extensions: _dropExtensions, ...dataRest } = data

  // data.id 被插件块 id 覆盖时，原值必须留进 internal，否则导出会丢。
  const mergedId = asString(activeBlock.id) || asString(data.id)
  const seededInternal = {}
  if (asString(data.id) !== '' && asString(data.id) !== mergedId) {
    seededInternal.id = data.id
  }

  // 只允许插件块覆盖它明确拥有的字段。
  // 直接 `{...data, ...activeBlock}` 会让插件块里的 description/personality 等
  // 未知键覆盖 data 的标准值——那是数据污染，不是合并。
  const merged = {
    ...dataRest,
    id: mergedId,
    name: asString(data.name) || asString(activeBlock.name),
    ...(typeof activeBlock.emoji === 'string' ? { emoji: activeBlock.emoji } : {}),
    ...(typeof activeBlock.style === 'string' ? { style: activeBlock.style } : {}),
    ...(typeof activeBlock.rules === 'string' ? { rules: activeBlock.rules } : {}),
    ...(typeof activeBlock.behavior === 'string' ? { behavior: activeBlock.behavior } : {}),
    extensionsRaw: stringifyExtensionsRaw({ v2, internal: seededInternal }),
  }

  // data 顶层的未知键由 normalizeRole 收进 internal 层
  return normalizeRole(merged, options)
}

/**
 * 内部角色卡 → SillyTavern V2 JSON。
 * 只写 dshCosplayManager，不写 dshCosplay（避免分叉）。
 * @param {object} role
 * @returns {object}
 */
export function toV2Card(role) {
  const source = isPlainObject(role) ? role : {}
  const raw = parseExtensionsRaw(source.extensionsRaw)

  const data = {}
  for (const field of V2_STANDARD_FIELDS) {
    data[field] = field === 'tags' ? asStringArray(source.tags) : asString(source[field])
  }
  data.name = asString(source.name)

  // internal 层回到 data 顶层（但不得覆盖标准字段）
  for (const [key, value] of Object.entries(raw.internal)) {
    if (Object.hasOwn(data, key) || key === 'extensions') continue
    data[key] = value
  }

  const pluginBlock = {}
  for (const field of PLUGIN_EXTENSION_FIELDS) {
    pluginBlock[field] = asString(source[field])
  }

  data.extensions = { ...raw.v2, [EXT_KEY]: pluginBlock }

  return { spec: 'chara_card_v2', spec_version: '2.0', data }
}

/** 从角色卡里读扩展块（供 UI 展示，不修改）。 */
export function readExtensionBlock(role) {
  const raw = parseExtensionsRaw(role?.extensionsRaw)
  return {
    v2Keys: Object.keys(raw.v2),
    internalKeys: Object.keys(raw.internal),
    v2: raw.v2,
    internal: raw.internal,
  }
}
```

---

## `src/migrate.js`

```js
/**
 * migrate.js — 从 dsh-cosplay 迁移角色卡的纯函数。
 *
 * 契约（DESIGN §8.7）：
 *   - 输入：源插件的 config（`override`，已按 §8.3 A 的规则取值）+ 当前本地 config
 *   - 输出：`{ roles, activeRoleId, thinkingStyle, migration, report }`，一次性提交
 *   - 去重按 id，**本地优先**；activeRole 不存在时置空；enabled 默认不导入
 *   - 纯函数：同一份结果既用于预览也用于提交
 *
 * 不假设输入完整：源 config 缺字段、类型错误、完全为空都能安全处理。
 */
import { normalizeRoles } from './store.js'

export const MIGRATION_SOURCE = 'dsh-cosplay'

function asString(value) {
  return typeof value === 'string' ? value : ''
}

/**
 * 计算一次迁移的完整结果。
 *
 * @param {object} input
 * @param {object|null} [input.source]   源插件 config（可能缺字段）
 * @param {object|null} [input.local]    本地当前 config
 * @param {string} [input.sourceVersion] 源插件版本，写入 migration 记录
 * @param {Date} [input.now]             时间注入，便于测试
 * @returns {{roles: object[], activeRoleId: string, thinkingStyle: 'neutral'|'role', migration: object, report: object}}
 */
export function buildMigrationResult(input = {}) {
  const source = input.source !== null && typeof input.source === 'object' ? input.source : {}
  const local = input.local !== null && typeof input.local === 'object' ? input.local : {}
  const sourceVersion = asString(input.sourceVersion) || 'unknown'
  const now = input.now instanceof Date ? input.now : new Date()

  const report = {
    added: [],
    kept: [],
    skipped: [],
    warnings: [],
    activeRoleId: null,
    activeRoleSource: 'none',
    importedEnabled: false, // 恒为 false：不迁移 enabled
    sourceVersion,
  }

  // ── 1. 规整源角色：缺 id / 缺 name / 坏类型一律跳过并记录（DESIGN §8.6）
  // 不为缺 id 的卡生成 id：同名不同卡会撞成同一个 id，且每次迁移结果可能漂移。
  const rawSourceRoles = Array.isArray(source.roles) ? source.roles : []
  const normalizedSource = normalizeRoles(rawSourceRoles)
  report.skipped.push(...normalizedSource.skipped)

  // ── 2. 规整本地角色 ──
  const normalizedLocal = normalizeRoles(Array.isArray(local.roles) ? local.roles : [])
  const merged = [...normalizedLocal.roles]
  const localIds = new Set(normalizedLocal.roles.map((role) => role.id))

  // ── 3. 去重合并：本地优先，同 id 的源角色不覆盖本地 ──
  for (const role of normalizedSource.roles) {
    if (localIds.has(role.id)) {
      report.kept.push(role.id)
      continue
    }
    merged.push(role)
    report.added.push(role.id)
  }

  // ── 4. activeRole：本地有效优先，其次源，否则置空 ──
  const localActive = asString(local.activeRoleId)
  const sourceActive = asString(source.activeRole)
  if (localActive !== '' && merged.some((role) => role.id === localActive)) {
    report.activeRoleId = localActive
    report.activeRoleSource = 'local'
  } else if (sourceActive !== '' && merged.some((role) => role.id === sourceActive)) {
    report.activeRoleId = sourceActive
    report.activeRoleSource = 'source'
  } else {
    report.activeRoleId = null
    report.activeRoleSource = 'none'
    if (sourceActive !== '') {
      report.warnings.push({
        index: -1,
        field: 'activeRole',
        detail: `源 activeRole「${sourceActive}」在合并结果中不存在，已置空`,
      })
    }
  }

  // ── 5. thinkingStyle：源给的是合法枚举才采用，否则保留本地 ──
  const sourceStyle = source.thinkingStyle
  const thinkingStyle =
    sourceStyle === 'role' || sourceStyle === 'neutral'
      ? sourceStyle
      : local.thinkingStyle === 'role'
        ? 'role'
        : 'neutral'

  // ── 6. 迁移审计记录 ──
  const migration = {
    from: MIGRATION_SOURCE,
    version: sourceVersion,
    at: now.toISOString(),
  }

  return {
    roles: merged,
    // 存储层空串表示"未选择"（schema 无 null），对外 report 用 null 表达语义
    activeRoleId: report.activeRoleId ?? '',
    thinkingStyle,
    migration,
    report,
  }
}
```

---

## `src/runtime.js`

```js
/**
 * runtime.js — 提供商侧纯逻辑：状态读取、身份解析、人格渲染、provider 工厂。
 *
 * 零 DSH 依赖：不 import 任何 @deepseek-ai 包，因此可以在 Node 里直接单测。
 * index.js 只负责 Config schema、服务接线和工具注册。
 */
import { decideInheritance, UNDETERMINED, NO_PRESET, isValidDefaultPolicy, validatePolicies } from './policy.js'

/** 段名与变量名（与 index.js 共用，避免两处写字面量）。 */
export const PERSONA_SECTION = 'persona-manager-persona'
export const PERSONA_VARIABLE = 'persona_manager_role'
export const PERSONA_ORDER = 10250

const THINKING_ROLE_PROMPT = [
  '【角色化思考】在思考过程中保持角色身份。',
  '以角色第一人称进行内心活动，用角色自己的语气、感受和判断来分析，',
  '而不是以通用助手的口吻复述任务。',
].join('')

/** 渲染顺序与标题。 */
const ROLE_SECTIONS = [
  ['description', '【身份】'],
  ['personality', '【性格】'],
  ['style', '【语气】'],
  ['rules', '【守则】'],
  ['behavior', '【行为】'],
  ['scenario', '【场景】'],
  ['mes_example', '【示例对话】'],
]

function readRef(ref, label) {
  try {
    return typeof ref?.get === 'function' ? ref.get() : ref
  } catch (error) {
    throw new Error(`read ${label} failed: ${error?.message ?? error}`)
  }
}

/**
 * 读取插件状态。每次调用都重新解包，禁止缓存。
 *
 * 宽容策略（provider 用）：读失败抛错、类型错误回落安全默认。
 * 同时把**结构性类型错误**记进 `issues`——写工具必须据此拒绝写入，
 * 否则"配置是坏字符串"会被伪装成"空角色库"然后被覆盖。
 */
export function readState(config) {
  const rolesRaw = readRef(config?.roles, 'roles')
  const policiesRaw = readRef(config?.agentPolicies, 'agentPolicies')
  const enabled = readRef(config?.enabled, 'enabled')
  const thinkingStyle = readRef(config?.thinkingStyle, 'thinkingStyle')
  const defaultPolicy = readRef(config?.defaultPolicy, 'defaultPolicy')
  const activeRoleId = readRef(config?.activeRoleId, 'activeRoleId')

  const issues = []
  if (!Array.isArray(rolesRaw)) {
    issues.push({ field: 'roles', expected: 'array', actual: typeof rolesRaw })
  }
  if (!Array.isArray(policiesRaw)) {
    issues.push({ field: 'agentPolicies', expected: 'array', actual: typeof policiesRaw })
  } else {
    // 数组合法但**条目内容非法**也必须记 issue：拼错的 policy 若回落默认值，会误注入。
    const policyIssues = validatePolicies(policiesRaw)
    if (policyIssues !== null) {
      issues.push({ field: 'agentPolicies', reason: 'invalid-entries', detail: policyIssues })
    }
  }
  // defaultPolicy 缺失视为“未配置”，不算损坏；存在但非法才是问题。
  if (defaultPolicy !== undefined && !isValidDefaultPolicy(defaultPolicy)) {
    issues.push({ field: 'defaultPolicy', expected: 'inherit|exclude', actual: String(defaultPolicy) })
  }

  return {
    enabled: typeof enabled === 'boolean' ? enabled : false,
    thinkingStyle: thinkingStyle === 'role' ? 'role' : 'neutral',
    defaultPolicy: defaultPolicy === 'exclude' ? 'exclude' : 'inherit',
    activeRoleId: typeof activeRoleId === 'string' ? activeRoleId : '',
    roles: Array.isArray(rolesRaw) ? rolesRaw : [],
    agentPolicies: Array.isArray(policiesRaw) ? policiesRaw : [],
    migration: readRef(config?.migration, 'migration') ?? {},
    issues,
  }
}

/** 当前激活角色（不存在返回 null）。 */
export function findActiveRole(state) {
  if (!state || typeof state.activeRoleId !== 'string' || state.activeRoleId === '') return null
  return state.roles.find((role) => role && role.id === state.activeRoleId) ?? null
}

/**
 * Agent → preset id。
 *
 * 返回值语义：
 *   - 字符串              → 该 preset id
 *   - null / undefined    → NO_PRESET（服务明确表示"没有选择"）
 *   - 带 id 的对象        → 取 id
 *   - 其他任何形状         → UNDETERMINED（异常，必须 fail-closed）
 *
 * 关键：不能把 false / 42 / {} 这类异常值当成 NO_PRESET——默认策略为 inherit 时
 * 那会导致误注入。
 */
export function resolvePresetId({ registry, agent } = {}) {
  const session = agent?.session
  if (session === undefined || session === null) return UNDETERMINED
  if (registry === undefined || registry === null) return UNDETERMINED
  try {
    const value = registry.presetForSession(session)
    if (value === null || value === undefined) return NO_PRESET
    if (typeof value === 'string') return value
    if (typeof value === 'object' && typeof value.id === 'string') return value.id
    return UNDETERMINED
  } catch {
    return UNDETERMINED
  }
}

/**
 * 把角色卡渲染成注入文本。空卡返回 ''。
 * @param {object|null} role
 * @param {'neutral'|'role'} thinkingStyle
 */
export function renderPersona(role, thinkingStyle = 'neutral') {
  if (!role || typeof role !== 'object') return ''
  const parts = []
  const systemPrompt = typeof role.system_prompt === 'string' ? role.system_prompt.trim() : ''
  if (systemPrompt !== '') parts.push(systemPrompt)
  for (const [field, title] of ROLE_SECTIONS) {
    const value = typeof role[field] === 'string' ? role[field].trim() : ''
    if (value === '') continue
    parts.push(field === 'mes_example' ? `${title}\n${value}` : `${title}${value}`)
  }
  if (thinkingStyle === 'role') parts.push(THINKING_ROLE_PROMPT)
  return parts.join('\n\n')
}

/**
 * 构造 provider。外部依赖全部注入，因此可脱离 DSH 单测。
 *
 * @param {object} deps
 * @param {() => object} deps.readState
 * @param {(context: object) => string|symbol} deps.resolvePreset
 * @param {(role: object, thinkingStyle: string) => string} deps.render
 * @returns {(context: object) => string}
 */
export function createPersonaProvider({ readState, resolvePreset, render }) {
  return function personaProvider(context) {
    let state
    try {
      state = readState()
    } catch {
      return '' // 配置读不出来 → 不注入
    }
    if (state.enabled !== true) return ''

    // 结构性配置错误（roles / agentPolicies 不是数组）→ fail-closed。
    // 注意：光把坏值回落成 [] 是不够的——agentPolicies 回落成 [] 后，
    // 若 defaultPolicy=inherit，provider 反而会把它当成“没有任何排除项”而注入。
    if (Array.isArray(state.issues) && state.issues.length > 0) return ''

    let presetId
    try {
      presetId = resolvePreset(context)
    } catch {
      return ''
    }

    const decision = decideInheritance({
      enabled: true,
      presetId,
      entries: state.agentPolicies,
      defaultPolicy: state.defaultPolicy,
    })
    if (!decision.inherit) return ''

    const role = findActiveRole(state)
    if (role === null) return ''

    try {
      return render(role, state.thinkingStyle) || ''
    } catch {
      return ''
    }
  }
}

/** 按名字生成稳定 id（同库内去重）。 */
export function generateRoleId(existingRoles, name) {
  const base =
    String(name ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'role'
  const ids = new Set((Array.isArray(existingRoles) ? existingRoles : []).map((role) => role?.id))
  if (!ids.has(base)) return base
  let index = 2
  while (ids.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}
```

---

## `src/tools.js`

```js
/**
 * tools.js — 工具的可测实现（零 DSH 依赖）。
 *
 * 每个 handler 只做两件事：读状态、决定是否写。写入通过注入的 `write`，
 * 因此测试可以断言"不该写的时候 write 调用次数为 0"。
 *
 * index.js 负责把这些 handler 包进 defineTool。
 */
import { normalizeRoles, fromV2Card, parseExtensionsRaw, KNOWN_ROLE_FIELDS } from './store.js'
import { buildMigrationResult } from './migrate.js'
import { generateRoleId, renderPersona } from './runtime.js'

function line(role, activeId) {
  const mark = role.id === activeId ? '★' : ' '
  const emoji = typeof role.emoji === 'string' && role.emoji !== '' ? `${role.emoji} ` : ''
  return `${mark} ${emoji}${role.name} (${role.id})`
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @param {object} deps
 * @param {() => object} deps.readState
 * @param {(patch: object) => Promise<void>} deps.write
 * @param {() => Date} [deps.now] 时间注入（迁移记录用）
 * @returns {Record<string, (args?: object) => Promise<string>>}
 */
export function createToolHandlers({ readState, write, now = () => new Date() }) {
  /**
   * 预览登记表：token → 已算好的待提交 patch + 本地状态指纹 + 输入参数。
   *
   * 提交只认 token，**不重算**——否则"预览源 A、提交源 B"会写入未预览过的结果。
   * 插件重载后表清空，用户需重新预览（可接受，且比写入错误数据安全）。
   */
  const previews = new Map()
  let previewSeq = 0

  /** 键序无关的稳定序列化，用于状态比对（避免 JSON 键序差异导致误判）。 */
  const stableStringify = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
    const keys = Object.keys(value).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`
  }

  /**
   * 状态快照：保存**完整序列化文本**而不是哈希。
   * 32 位哈希 + 长度会碰撞（同长度的 "Aa"/"BB" 就可能相同），不能作为一致性证明。
   * 字段覆盖迁移读取的所有内容 + 提交会覆盖的 migration。
   */
  const snapshotState = (state) =>
    stableStringify({
      roles: state.roles,
      activeRoleId: state.activeRoleId,
      thinkingStyle: state.thinkingStyle,
      agentPolicies: state.agentPolicies,
      migration: state.migration,
    })

  const makeToken = () => {
    previewSeq += 1
    return `pv-${Date.now().toString(36)}-${previewSeq}-${Math.random().toString(36).slice(2, 8)}`
  }

  const STRING_FIELDS = [
    'id', 'name', 'emoji', 'description', 'personality', 'scenario', 'first_mes', 'mes_example',
    'system_prompt', 'post_history_instructions', 'creator_notes', 'character_version', 'creator',
    'style', 'rules', 'behavior',
  ]

  /**
   * extensionsRaw 严格校验：必须是非空字符串、合法 JSON、**只有 v2/internal 两个键**，
   * 且两个键的值必须是对象。
   *
   * 只查 JSON 语法是不够的：`{"v2":[1]}` 会被 parseExtensionsRaw 静默回落成 {}，
   * 多出来的键会被丢弃——那都是数据丢失。
   */
  const extensionsProblem = (raw, index) => {
    if (raw === undefined) return null
    if (typeof raw !== 'string') {
      return `第 ${index} 张卡的 extensionsRaw 不是字符串（${typeof raw}）`
    }
    if (raw.trim() === '') return null
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return `第 ${index} 张卡的 extensionsRaw 不是合法 JSON`
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return `第 ${index} 张卡的 extensionsRaw 必须是对象`
    }
    const extra = Object.keys(parsed).filter((k) => k !== 'v2' && k !== 'internal')
    if (extra.length > 0) {
      return `第 ${index} 张卡的 extensionsRaw 含未知顶层键：${extra.join(',')}`
    }
    for (const layer of ['v2', 'internal']) {
      const value = parsed[layer]
      if (value === undefined) continue
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return `第 ${index} 张卡的 extensionsRaw.${layer} 必须是对象`
      }
    }
    return null
  }

  /** 单卡类型检查：规整会静默改造非法类型，写前必须逐张确认无损。 */
  const roleTypeProblem = (role, index) => {
    if (role === null || typeof role !== 'object' || Array.isArray(role)) {
      return `第 ${index} 张卡不是对象`
    }
    for (const field of STRING_FIELDS) {
      if (role[field] !== undefined && typeof role[field] !== 'string') {
        return `第 ${index} 张卡的 ${field} 不是字符串（${typeof role[field]}）`
      }
    }
    // id / name 会被 normalizeRole 做 trim；有前后空白就说明规整必然改写它
    if (typeof role.id === 'string' && role.id !== role.id.trim()) {
      return `第 ${index} 张卡的 id 含前后空白`
    }
    if (typeof role.name === 'string' && role.name !== role.name.trim()) {
      return `第 ${index} 张卡的 name 含前后空白`
    }
    if (role.tags !== undefined) {
      if (!Array.isArray(role.tags)) return `第 ${index} 张卡的 tags 不是数组`
      if (role.tags.some((tag) => typeof tag !== 'string')) {
        return `第 ${index} 张卡的 tags 含非字符串元素`
      }
    }
    const extIssue = extensionsProblem(role.extensionsRaw, index)
    if (extIssue !== null) return extIssue
    const ext = parseExtensionsRaw(role.extensionsRaw)

    // 顶层 extensions 与 extensionsRaw.v2 冲突 → 规整会丢后出现的值，拒绝。
    // 非对象的 extensions 会被 normalizeRole 跳过，同样是静默丢数据。
    if (role.extensions !== undefined) {
      if (!isPlainObject(role.extensions)) {
        return `第 ${index} 张卡的 extensions 不是对象（${typeof role.extensions}）`
      }
      for (const [key, value] of Object.entries(role.extensions)) {
        if (!Object.hasOwn(ext.v2, key)) continue
        const left = JSON.stringify(ext.v2[key])
        const right = JSON.stringify(value)
        if (left !== right) {
          return `第 ${index} 张卡的 extensions.${key} 与 extensionsRaw.v2 冲突（值不同，无法无损规整）`
        }
      }
    }

    // 顶层未知字段与 extensionsRaw.internal 同名但值不同 → 规整必然丢一个，拒绝。
    for (const key of Object.keys(role)) {
      if (KNOWN_ROLE_FIELDS.includes(key) || key === 'extensions') continue
      if (!Object.hasOwn(ext.internal, key)) continue
      const left = JSON.stringify(ext.internal[key])
      const right = JSON.stringify(role[key])
      if (left !== right) {
        return `第 ${index} 张卡的顶层字段 ${key} 与 extensionsRaw.internal 冲突（值不同，无法无损规整）`
      }
    }
    return null
  }

  /**
   * 写入前的状态检查：
   *   1. 结构性类型错误 → 拒绝
   *   2. 任意一张卡字段类型非法 → 拒绝（否则写入会静默改写它，甚至波及其他卡）
   */
  const stateProblem = (state) => {
    if (Array.isArray(state.issues) && state.issues.length > 0) {
      const detail = state.issues
        .map((issue) => `${issue.field}(${issue.actual ?? issue.reason ?? 'invalid'})`)
        .join('、')
      return `配置字段类型异常：${detail}，拒绝写入（请先修复配置）`
    }
    for (let index = 0; index < state.roles.length; index++) {
      const problem = roleTypeProblem(state.roles[index], index)
      if (problem !== null) return `${problem}，拒绝写入（请先修复后再操作）`
    }
    const { skipped } = normalizeRoles(state.roles)
    if (skipped.length > 0) {
      return `本地角色库有 ${skipped.length} 张无效卡（索引 ${skipped.map((s) => s.index).join(', ')}），请先修复后再写入`
    }
    return null
  }

  const parseSource = (args) => {
    try {
      return { ok: true, value: JSON.parse(String(args?.sourceRoles ?? '[]')) }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  const handlers = {
    async persona_list() {
      const state = readState()
      const head = state.enabled ? '角色设定：开启' : '角色设定：关闭'
      if (state.roles.length === 0) return `${head}\n角色库为空。`
      return [head, ...state.roles.map((role) => line(role, state.activeRoleId))].join('\n')
    },

    async persona_show(args) {
      const state = readState()
      const target = args?.id
        ? state.roles.find((role) => role.id === args.id)
        : state.roles.find((role) => role.id === state.activeRoleId)
      if (!target) return args?.id ? `未找到角色: ${args.id}` : '当前未激活任何角色。'
      return renderPersona(target, 'neutral') || `角色「${target.name}」没有可渲染内容。`
    },

    async persona_switch(args) {
      const state = readState()
      if (!state.enabled) return '全局人格未开启。请先在设置页打开开关，再切换角色。'
      // 配置结构性损坏时，provider 已经不注入；此处同样拒绝写入，保持一致。
      const problem = stateProblem(state)
      if (problem) return `切换失败：${problem}`
      const id = args?.id === 'null' ? '' : String(args?.id ?? '')
      const target = state.roles.find((role) => role.id === id) ?? null
      if (id !== '' && target === null) return `未找到角色: ${id}`
      await write({ activeRoleId: id })
      return id === '' ? '已退出扮演。' : `已切换到角色「${target.name}」。`
    },

    async persona_upsert(args) {
      const name = String(args?.name ?? '').trim()
      if (name === '') return '保存失败：name 不能为空'

      const state = readState()
      const problem = stateProblem(state)
      if (problem) return `保存失败：${problem}`

      const id = args?.id ? String(args.id) : generateRoleId(state.roles, name)
      const existing = state.roles.find((role) => role.id === id) ?? null
      const merged = {
        ...(existing ?? {}),
        id,
        name,
        emoji: args?.emoji ?? existing?.emoji ?? '',
        system_prompt: args?.system_prompt ?? existing?.system_prompt ?? '',
        description: args?.description ?? existing?.description ?? '',
        personality: args?.personality ?? existing?.personality ?? '',
        style: args?.style ?? existing?.style ?? '',
        rules: args?.rules ?? existing?.rules ?? '',
        behavior: args?.behavior ?? existing?.behavior ?? '',
        scenario: args?.scenario ?? existing?.scenario ?? '',
        first_mes: args?.first_mes ?? existing?.first_mes ?? '',
        mes_example: args?.mes_example ?? existing?.mes_example ?? '',
      }

      const nextList = existing
        ? state.roles.map((role) => (role.id === id ? merged : role))
        : [...state.roles, merged]
      const { roles, skipped } = normalizeRoles(nextList)

      if (skipped.length > 0 || !roles.some((role) => role.id === id)) {
        return `保存失败：目标卡未通过校验${skipped.length > 0 ? `（${skipped.length} 张被跳过）` : ''}`
      }

      await write({ roles })
      return `已保存角色「${name}」(${id})。`
    },

    async persona_remove(args) {
      const state = readState()
      const id = String(args?.id ?? '')
      if (!state.roles.some((role) => role.id === id)) return `未找到角色: ${id}`
      const problem = stateProblem(state)
      if (problem) return `删除失败：${problem}`
      const roles = state.roles.filter((role) => role.id !== id)
      await write({ roles, ...(state.activeRoleId === id ? { activeRoleId: '' } : {}) })
      return `已删除角色 ${id}。`
    },

    async persona_import_v2(args) {
      let parsed
      try {
        parsed = JSON.parse(String(args?.cards ?? ''))
      } catch (error) {
        return `JSON 解析失败：${error?.message ?? error}`
      }
      const list = Array.isArray(parsed) ? parsed : [parsed]
      const state = readState()
      const problem = stateProblem(state)
      if (problem) return `导入失败：${problem}`

      const local = [...state.roles]
      const localIds = new Set(local.map((role) => role.id))
      const added = []
      const skipped = []
      const overwrite = args?.overwrite === true

      for (let index = 0; index < list.length; index++) {
        const role = fromV2Card(list[index])
        if (role === null) {
          skipped.push({ index, reason: 'invalid-card' })
          continue
        }
        if (role.id === '') {
          skipped.push({ index, reason: 'missing-id' })
          continue
        }
        if (localIds.has(role.id) && !overwrite) {
          skipped.push({ index, id: role.id, reason: 'duplicate-id' })
          continue
        }
        const at = local.findIndex((item) => item.id === role.id)
        if (at >= 0) local[at] = role
        else local.push(role)
        localIds.add(role.id)
        added.push(role.id)
      }

      if (added.length === 0) {
        return JSON.stringify({ added: [], skipped, total: list.length, saved: false }, null, 2)
      }

      const { roles: nextRoles, skipped: normalizeSkipped } = normalizeRoles(local)
      const lost = added.filter((id) => !nextRoles.some((role) => role.id === id))
      if (lost.length > 0 || normalizeSkipped.length > 0) {
        return JSON.stringify(
          {
            added: [],
            skipped,
            total: list.length,
            saved: false,
            error: `写入前校验失败：${lost.length} 张卡未通过规整，${normalizeSkipped.length} 张被跳过`,
          },
          null,
          2,
        )
      }

      await write({ roles: nextRoles })
      return JSON.stringify({ added, skipped, total: list.length, saved: true }, null, 2)
    },

    async persona_migrate_preview(args) {
      const parsed = parseSource(args)
      if (!parsed.ok) return `JSON 解析失败：${parsed.error}`
      const state = readState()
      const problem = stateProblem(state)
      if (problem) return `预览失败：${problem}`

      // 只读一次 state：快照与结果必须来自同一份数据。
      const result = buildMigrationResult({
        source: {
          roles: parsed.value,
          activeRole: args?.sourceActiveRole ?? '',
          thinkingStyle: args?.sourceThinkingStyle ?? '',
        },
        local: state,
        sourceVersion: args?.sourceVersion,
        now: now(),
      })

      const patch = {
        roles: result.roles,
        activeRoleId: result.activeRoleId,
        thinkingStyle: result.thinkingStyle,
        migration: result.migration,
      }

      const token = makeToken()
      previews.set(token, {
        // 深拷贝：防止 patch 引用之后可能被原地修改的对象
        patch: JSON.parse(JSON.stringify(patch)),
        snapshot: snapshotState(state),
        createdAt: new Date().toISOString(),
      })

      return JSON.stringify(
        {
          ...result.report,
          willSetActiveRoleId: result.activeRoleId,
          willSetThinkingStyle: result.thinkingStyle,
          totalRolesAfter: result.roles.length,
          token,
          expiresHint: '插件重载后 token 失效；提交前不得修改本地配置',
        },
        null,
        2,
      )
    },

    async persona_migrate_apply(args) {
      const token = String(args?.token ?? '')
      if (token === '') return '提交失败：缺少 token，请先调用 persona_migrate_preview'

      const record = previews.get(token)
      if (record === undefined) {
        return '提交失败：token 无效或已过期，请重新预览（插件重载会清空预览）'
      }

      // **同步消费**：先删除再 await，否则并发两次 apply 都能拿到同一条记录。
      // 之后任何失败（状态变化、写入异常）都不复活 token——保守要求重新预览。
      previews.delete(token)

      const state = readState()
      const problem = stateProblem(state)
      if (problem) return `提交失败：${problem}（token 已失效，请修复后重新预览）`

      if (snapshotState(state) !== record.snapshot) {
        return '提交失败：本地配置在预览后已变化，请重新预览（token 已失效）'
      }

      // 写入的是**预览时算好的 patch**，不重算——避免"预览 A、提交 B"。
      try {
        await write(record.patch)
      } catch (error) {
        // settings.update 抛错不能证明没有部分写入：token 已失效，要求重新读取状态再预览。
        return `提交失败：写入异常（${error?.message ?? error}）。token 已失效，请重新检查配置后再预览。`
      }

      return JSON.stringify({ saved: true, patch: record.patch }, null, 2)
    },
  }

  /**
   * 写工具串行化：把「读取 → 校验 → 写入」当成一个不可交错的整体排队。
   *
   * 没有这层时，两个 upsert 可能各自读到同一份旧状态、分别构造完整 roles 数组，
   * 后完成的写入会覆盖先完成的。这里只覆盖经本插件的写入；外部编辑仍无 CAS 保护。
   */
  const WRITE_TOOLS = [
    'persona_switch',
    'persona_upsert',
    'persona_remove',
    'persona_import_v2',
    'persona_migrate_apply',
  ]
  let chain = Promise.resolve()
  for (const toolName of WRITE_TOOLS) {
    const original = handlers[toolName]
    if (typeof original !== 'function') continue
    handlers[toolName] = (args) => {
      const run = chain.then(
        () => original(args),
        () => original(args),
      )
      // 链路只关心“前一个已完成”，不关心其成败
      chain = run.then(
        () => undefined,
        () => undefined,
      )
      return run
    }
  }

  return handlers
}
```

---

## `src/index.js`

```js
/**
 * dsh-persona-manager — 主机侧插件入口。
 *
 * 职责分工：
 *   runtime.js  纯逻辑（状态读取、身份解析、人格渲染、provider 工厂）—— 零 DSH 依赖
 *   tools.js    工具实现（读状态 + 决定是否写）—— 零 DSH 依赖，可断言写入次数
 *   policy.js   三态决策
 *   store.js    角色卡编解码
 *   migrate.js  迁移合并
 *   index.js    Config schema + 服务接线 + 工具元数据（本文件）
 *
 * 未安装验证前，本文件只保证“可加载、可单测”，不算验收通过。
 */
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { PERSONA_ORDER, PERSONA_SECTION, PERSONA_VARIABLE, createPersonaProvider, readState, renderPersona, resolvePresetId } from './runtime.js'
import { createToolHandlers } from './tools.js'

export const name = 'persona-manager'
export const inject = ['settings', 'systemPrompt']
export const ENTRY_ID = 'persona-manager'

// ── Config ────────────────────────────────────────────────────────────────
const RoleCardSchema = z.object({
  id: z.string().required(),
  name: z.string().required(),
  emoji: z.string().default(''),
  description: z.string().default(''),
  personality: z.string().default(''),
  scenario: z.string().default(''),
  first_mes: z.string().default(''),
  mes_example: z.string().default(''),
  system_prompt: z.string().default(''),
  post_history_instructions: z.string().default(''),
  creator_notes: z.string().default(''),
  character_version: z.string().default(''),
  creator: z.string().default(''),
  tags: z.array(z.string()).default([]),
  style: z.string().default(''),
  rules: z.string().default(''),
  behavior: z.string().default(''),
  // 字符串 JSON：{"v2":{...},"internal":{...}}（对象字段在 update 下无法清空）
  extensionsRaw: z.string().default(''),
})

const AgentPolicySchema = z.object({
  presetId: z.string().required(),
  policy: z.union(['inherit', 'exclude']).required(),
})

export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  thinkingStyle: z.union(['neutral', 'role']).default('neutral').volatile(),
  defaultPolicy: z.union(['inherit', 'exclude']).default('inherit').volatile(),
  activeRoleId: z.string().default('').volatile(),
  roles: z.array(RoleCardSchema).default([]).volatile(),
  agentPolicies: z.array(AgentPolicySchema).default([]).volatile(),
  migration: z.object({
    from: z.string().default(''),
    version: z.string().default(''),
    at: z.string().default(''),
  }).default({}).volatile(),
})

// ── 工具元数据（实现见 tools.js） ─────────────────────────────────────────
const textOutput = {
  schema: { type: 'string' },
  render(_args, value) {
    return [{ type: 'text', text: String(value) }]
  },
}

const TOOL_METADATA = {
  persona_list: {
    description: '列出角色库全部角色及当前激活角色（管理工具，全局开关关闭时也可用）。',
    parameters: {},
  },
  persona_show: {
    description: '查看当前激活角色的角色卡，或按 id 查看指定角色。',
    parameters: { id: { type: 'string', description: '角色 id；省略时返回当前激活角色。' } },
  },
  persona_switch: {
    description: '切换当前全局角色（按 id）；传字符串 "null" 退出扮演。全局开关关闭时不可用。',
    parameters: { id: { type: 'string', required: true, description: '角色 id；"null" 表示退出扮演' } },
  },
  persona_upsert: {
    description: '创建或更新角色卡（管理工具，全局开关关闭时也可用）。未提供 id 时按 name 生成 id；字段兼容 SillyTavern v2。',
    parameters: {
      id: { type: 'string', description: '既有角色 id；省略表示新建' },
      name: { type: 'string', required: true, description: '角色显示名' },
      emoji: { type: 'string', description: '头像字符' },
      system_prompt: { type: 'string', description: '置顶指令块' },
      description: { type: 'string', description: '身份与背景' },
      personality: { type: 'string', description: '性格' },
      style: { type: 'string', description: '说话风格' },
      rules: { type: 'string', description: '行为守则' },
      behavior: { type: 'string', description: '行为模式' },
      scenario: { type: 'string', description: '场景' },
      first_mes: { type: 'string', description: '开场白' },
      mes_example: { type: 'string', description: '示例对话' },
    },
  },
  persona_remove: {
    description: '从角色库删除角色（管理工具，全局开关关闭时也可用）。',
    parameters: { id: { type: 'string', required: true, description: '角色 id' } },
  },
  persona_import_v2: {
    description: '导入 SillyTavern V2 角色卡 JSON（方案 B）。已存在同 id 的卡默认跳过；返回体含 saved 字段。',
    parameters: {
      cards: { type: 'string', required: true, description: 'V2 卡 JSON，单个对象或数组' },
      overwrite: { type: 'boolean', description: '是否覆盖同 id 的本地卡（默认 false）' },
    },
  },
  persona_migrate_preview: {
    description: '迁移预览（方案 B）：传入原插件 config 的 roles 数组 JSON，返回报告与一次性 token，**不写入**。',
    parameters: {
      sourceRoles: { type: 'string', required: true, description: '原插件 config 的 roles 数组 JSON' },
      sourceVersion: { type: 'string', description: '原插件版本，如 0.5.1' },
      sourceActiveRole: { type: 'string', description: '原插件 activeRole' },
      sourceThinkingStyle: { type: 'string', description: '原插件 thinkingStyle' },
    },
  },
  persona_migrate_apply: {
    description: '迁移提交（方案 B）：只接受 preview 返回的 token，校验本地状态后写入**预览时算好的结果**。不重算，防止预览 A 提交 B。',
    parameters: {
      token: { type: 'string', required: true, description: '预览返回的一次性 token' },
    },
  },
}

// ── 插件入口 ──────────────────────────────────────────────────────────────
export function apply(ctx, config) {
  const read = () => readState(config)
  const registry = () => {
    try {
      return ctx.get('agentPresets')
    } catch {
      return undefined
    }
  }

  const provider = createPersonaProvider({
    readState: read,
    resolvePreset: (context) => resolvePresetId({ registry: registry(), agent: context?.agent }),
    render: renderPersona,
  })

  ctx.systemPrompt.variable(PERSONA_VARIABLE, provider)
  ctx.systemPrompt.section({
    name: PERSONA_SECTION,
    order: PERSONA_ORDER,
    text: `{{${PERSONA_VARIABLE}}}`,
  })

  const write = async (patch) => {
    await ctx.settings.update(ENTRY_ID, patch)
  }

  const handlers = createToolHandlers({ readState: read, write })

  const tools = (() => {
    try {
      return ctx.get('tools')
    } catch {
      return undefined
    }
  })()
  if (tools === undefined || tools === null || typeof tools.register !== 'function') {
    console.log(`[persona-manager] loaded without tools (entry=${ENTRY_ID})`)
    return
  }

  let registered = 0
  for (const [toolName, meta] of Object.entries(TOOL_METADATA)) {
    const handler = handlers[toolName]
    if (typeof handler !== 'function') continue
    try {
      tools.register(
        defineTool({
          name: toolName,
          description: meta.description,
          parameters: meta.parameters,
          output: textOutput,
          execute: (args) => handler(args ?? {}),
        }),
      )
      registered += 1
    } catch (error) {
      console.warn(`[persona-manager] register ${toolName} failed: ${error?.message ?? error}`)
    }
  }

  const total = Object.keys(TOOL_METADATA).length
  console.log(
    `[persona-manager] loaded (entry=${ENTRY_ID}, tools=${registered}/${total}${registered < total ? ' — 有工具注册失败' : ''})`,
  )
}
```

---

## `package.json`

```json
{
  "name": "dsh-persona-manager",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "description": "Per-agent global persona manager for DeepSeek Harness: one global role library, per-preset inheritance control, zero injection when a preset is excluded.",
  "main": "src/index.js",
  "exports": {
    ".": "./src/index.js",
    "./package.json": "./package.json"
  },
  "files": [
    "src/",
    "cordis.patch.yml",
    "README.md",
    "LICENSE"
  ],
  "scripts": {
    "test": "node --test test/"
  },
  "keywords": [
    "dsh",
    "deepseek-harness",
    "cosplay",
    "persona",
    "cordis"
  ],
  "license": "MIT",
  "peerDependencies": {
    "@deepseek-ai/cordis": "^4.0.1",
    "@deepseek-ai/schemastery": "^3.18.1",
    "@deepseek-ai/dsh-system-prompt": "^0.2.0-rc.2",
    "@deepseek-ai/dsh-tools": "^0.2.0-rc.2"
  }
}
```

---

## `scripts/install.sh`

```bash
#!/usr/bin/env bash
# dsh-persona-manager 安装器
#
# 按 docs/INSTALL-CONTRACT.md 执行：只往 profile patch 追加固定 4 行的 insert 段，
# 并把 package.json + src/ 复制进 node_modules。
#
# 用法：
#   bash install.sh [--dry-run] [--baseline <file>]
#
# 安全约定：
#   - 全部前置检查（含基线比对）在任何写操作之前；任一失败 → 不改动任何文件。
#   - --dry-run 不备份、不建目录。
#   - 不覆盖已有安装，备份文件名冲突时自动加序号。
#   - 追加前要求 patch 以换行结尾，避免把注册注释粘到原末行。
#   - patch 用"同目录临时文件 + mv 原子替换"，不是先截断再写。
#   - 复制或替换失败时回滚，并明确报告回滚是否完整。
#
# 假设：安装期间没有其他进程同时修改该 profile 的 patch。
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PROFILE="${DSH_PROFILE_DIR:-$HOME/.dsh/profiles/desktop}"
PATCH="$PROFILE/cordis.patch.yml"
ENTRY_ID="persona-manager"
PKG="dsh-persona-manager"
DST="$PROFILE/node_modules/$PKG"
HEADER='# ── dsh-persona-manager 注册段 ──'
REQUIRED_SRC="index.js runtime.js tools.js store.js migrate.js policy.js"

MODE="apply"
BASELINE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE="dry-run"; shift ;;
    --baseline)
      [ $# -ge 2 ] || { echo "ERROR: --baseline 缺少文件参数" >&2; exit 2; }
      BASELINE="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

echo "== source: $ROOT"
echo "== profile: $PROFILE"
echo "== mode: $MODE"

fail() { echo "ERROR: $*" >&2; echo "已中止，未修改任何文件。" >&2; exit 1; }

# ── 1. 源完整性（入口 + 全部传递依赖） ───────────────────────────────────
[ -f "$ROOT/package.json" ] || fail "源包缺少 package.json"
[ -d "$ROOT/src" ] || fail "源包缺少 src 目录"
for f in $REQUIRED_SRC; do
  [ -f "$ROOT/src/$f" ] || fail "源包缺少 src/$f（安装后插件将无法加载）"
done
echo "== 源完整性检查通过（$(echo $REQUIRED_SRC | wc -w) 个必需文件）"

# ── 2. 目标与 patch 前置条件 ─────────────────────────────────────────────
[ -f "$PATCH" ] || fail "profile patch 不存在: $PATCH"
[ -r "$PATCH" ] || fail "profile patch 不可读: $PATCH"
[ -s "$PATCH" ] || fail "profile patch 是空文件，拒绝安装（契约要求非空且以换行结尾）"

if [ -n "$(tail -c 1 "$PATCH" 2>/dev/null || true)" ]; then
  fail "profile patch 末尾没有换行，无法安全追加；请先规范化该文件"
fi

# 宽松检查：任何形态的已有注册（包括 `- id: 'persona-manager'` 带引号）都拒绝，
# 因为安装器无法安全判定其结构，也不应产生重复注册。
if grep -q "persona-manager" "$PATCH" 2>/dev/null; then
  fail "patch 里已存在 persona-manager 相关注册（含无法识别的形态），拒绝安装"
fi

if [ -e "$DST" ]; then
  fail "模块目录已存在，拒绝覆盖: $DST"
fi

# ── 3. 基线前置比对（在任何写操作之前） ──────────────────────────────────
if [ -n "$BASELINE" ]; then
  [ -f "$BASELINE" ] || fail "基线文件不存在: $BASELINE"
  if ! diff -q "$BASELINE" "$PATCH" >/dev/null; then
    echo "ERROR: 当前 patch 与基线不一致，拒绝安装（未做任何修改）" >&2
    diff "$BASELINE" "$PATCH" | head -20 >&2
    exit 1
  fi
  echo "== 基线前置比对通过"
fi

echo "== 前置检查通过"

if [ "$MODE" = "dry-run" ]; then
  echo "== dry-run：将追加以下内容到 patch 末尾"
  printf '%s\n' "$HEADER" "- insert:" "    - id: $ENTRY_ID" "      name: $PKG"
  echo "== dry-run：未创建目录、未备份、未修改任何文件"
  exit 0
fi

# ── 4. 备份（不覆盖已有文件）与回滚准备 ──────────────────────────────────
STAMP="${INSTALL_TEST_STAMP:-$(date +%Y%m%d-%H%M%S)}"
BACKUP="$PATCH.install.$STAMP"
n=1
while [ -e "$BACKUP" ]; do
  BACKUP="$PATCH.install.$STAMP-$n"
  n=$((n + 1))
done

TMP="$(mktemp "$(dirname "$PATCH")/.patch-install.XXXXXX")"

COPIED=0
TMP_READY=0        # 内容已写进临时文件
PATCH_REPLACED=0   # 临时文件已替换成真实 patch
CREATED_NM=0
IN_CLEANUP=0

cleanup() {
  local code=$?
  rm -f "$TMP" 2>/dev/null || true
  [ "$IN_CLEANUP" = "1" ] && return
  IN_CLEANUP=1
  [ "$code" -eq 0 ] && return
  set +e
  local ok=1
  echo "" >&2
  echo "== 安装中断（exit $code），开始回滚" >&2
  if [ "$COPIED" = "1" ]; then
    if rm -rf "$DST" 2>/dev/null && [ ! -e "$DST" ]; then
      echo "   已删除 $DST" >&2
    else
      echo "   !! 删除失败: $DST" >&2
      ok=0
    fi
  fi
  # 只有真实 patch 被替换过才需要还原；仅在临时文件里操作过时不动原文件，
  # 避免把期间的外部编辑覆盖掉。
  if [ "$PATCH_REPLACED" = "1" ] && [ -f "$BACKUP" ]; then
    if cp -p "$BACKUP" "$PATCH" 2>/dev/null; then
      echo "   已用备份还原 patch" >&2
    else
      echo "   !! 还原失败，请手工执行：cp \"$BACKUP\" \"$PATCH\"" >&2
      ok=0
    fi
  elif [ "$TMP_READY" = "1" ]; then
    echo "   原 patch 未被替换，无需还原" >&2
  fi
  if [ "$CREATED_NM" = "1" ] && [ -d "$PROFILE/node_modules" ]; then
    if [ -z "$(ls -A "$PROFILE/node_modules" 2>/dev/null)" ]; then
      rmdir "$PROFILE/node_modules" 2>/dev/null || ok=0
    fi
  fi
  if [ "$ok" = "1" ]; then
    echo "   环境已回滚到安装前状态" >&2
  else
    echo "!! 回滚不完整，备份在: $BACKUP" >&2
  fi
  exit "$code"
}
trap cleanup EXIT

echo "== 备份 patch -> $(basename "$BACKUP")"
cp -p "$PATCH" "$BACKUP"

# ── 5. 复制模块 ─────────────────────────────────────────────────────────
if [ ! -d "$PROFILE/node_modules" ]; then
  mkdir -p "$PROFILE/node_modules"
  CREATED_NM=1
fi

echo "== 复制模块到 $DST"
COPIED=1
mkdir -p "$DST"
cp -p "$ROOT/package.json" "$DST/package.json"
cp -r "$ROOT/src" "$DST/src"

for f in $REQUIRED_SRC; do
  [ -f "$DST/src/$f" ] || fail "复制后缺少 src/$f"
done
[ -f "$DST/package.json" ] || fail "复制后缺少 package.json"
echo "== 模块复制完成"

if [ "${INSTALL_TEST_FAIL_AFTER_COPY:-}" = "1" ]; then
  echo "TEST HOOK: simulated failure after copy" >&2
  exit 1
fi

# ── 6. 在临时文件上追加，校验后原子替换 ─────────────────────────────────
cp -p "$PATCH" "$TMP"
{
  printf '%s\n' "$HEADER"
  printf '%s\n' "- insert:"
  printf '%s\n' "    - id: $ENTRY_ID"
  printf '%s\n' "      name: $PKG"
} >> "$TMP"
TMP_READY=1

if [ "${INSTALL_TEST_FAIL_AFTER_APPEND:-}" = "1" ]; then
  echo "TEST HOOK: simulated failure after append" >&2
  exit 1
fi

# 校验追加结果与契约一致（段首注释 + 3 行条目）
TAIL4="$(tail -n 4 "$TMP")"
EXPECT="$(printf '%s\n' "$HEADER" "- insert:" "    - id: $ENTRY_ID" "      name: $PKG")"
if [ "$TAIL4" != "$EXPECT" ]; then
  fail "追加后的末尾与契约定不符"
fi

# 原子替换：TMP 由 cp -p 创建，已继承原 patch 权限
mv "$TMP" "$PATCH"
PATCH_REPLACED=1
echo "== patch 已更新（原子替换）"

echo "== 安装完成（尚未生效）：需完全退出并重新启动 DeepSeek Harness"
echo "   备份：$BACKUP"
```

---

## `scripts/uninstall.sh`

```bash
#!/usr/bin/env bash
# dsh-persona-manager 卸载器
#
# 删除三类：
#   1. patch 里的 insert 注册段（严格白名单结构）
#   2. configEditor 新建的顶层 `- id: persona-manager` 行（含 config 块）
#   3. node_modules/<package>（需 --force-clean-dirs）
#
# 用法：
#   bash uninstall.sh [--dry-run] [--force-clean-dirs] [--baseline <file>]
#
# 安全约定：
#   - 参数、基线文件、两段结构校验全部在**任何写操作之前**完成。
#   - dry-run 绝对只读（不删文件、不删目录、不改权限）。
#   - 结构必须是安装器生成的白名单形态；任何额外内容 → 中止。
#   - 结果写入同目录临时文件，权限继承原文件，最后一次性替换。
#   - 保留原文件的末尾换行状态。
#   - 残留、目录未删、基线不一致 → 退出码非零。
set -euo pipefail

PROFILE="${DSH_PROFILE_DIR:-$HOME/.dsh/profiles/desktop}"
PATCH="$PROFILE/cordis.patch.yml"
ENTRY_ID="persona-manager"
PKG="dsh-persona-manager"
DST="$PROFILE/node_modules/$PKG"
HEADER='# ── dsh-persona-manager 注册段 ──'

MODE="apply"
CLEAN_DIRS=0
BASELINE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE="dry-run"; shift ;;
    --force-clean-dirs) CLEAN_DIRS=1; shift ;;
    --baseline)
      [ $# -ge 2 ] || { echo "ERROR: --baseline 缺少文件参数" >&2; exit 2; }
      BASELINE="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

echo "== profile: $PROFILE"
echo "== mode: $MODE"

if [ ! -f "$PATCH" ]; then
  echo "ERROR: $PATCH 不存在" >&2
  exit 1
fi

# 基线必须是可读文件——在任何写操作之前检查，dry-run 也要检查。
if [ -n "$BASELINE" ] && [ ! -f "$BASELINE" ]; then
  echo "ERROR: 基线文件不存在: $BASELINE" >&2
  exit 1
fi

line_at() { sed -n "${1}p" "$PATCH"; }
line_count() { awk 'END { print NR }' "$PATCH"; }
abort() { echo "ERROR: $*" >&2; echo "已中止，未修改任何文件。" >&2; exit 1; }

# ── 1. insert 段：严格白名单（前 4 行精确匹配，其后到顶层边界只允许空行） ─
S1=""
E1=""
STARTS="$(grep -nxF -- "$HEADER" "$PATCH" | cut -d: -f1 || true)"
if [ -n "${STARTS:-}" ]; then
  CNT="$(printf '%s\n' "$STARTS" | grep -c . || true)"
  [ "$CNT" -eq 1 ] || abort "找到 $CNT 处 insert 段首，拒绝自动删除"
  S1="$STARTS"
  [ "$(line_at $((S1 + 1)))" = "- insert:" ] || abort "第 $((S1 + 1)) 行不是 - insert:"
  [ "$(line_at $((S1 + 2)))" = "    - id: $ENTRY_ID" ] || abort "第 $((S1 + 2)) 行不是本插件条目"
  [ "$(line_at $((S1 + 3)))" = "      name: $PKG" ] || abort "第 $((S1 + 3)) 行不是本插件 name"

  # 段真正结束在下一个顶格 `- ` 条目（或文件末尾）。
  # 注意：顶格注释**不是**边界——它后面可能还挂着本不该删的缩进条目，
  # 因此注释会让下面的“只允许空行”检查直接中止。
  BOUND="$(awk -v s="$S1" 'NR > s + 3 && $0 ~ /^-[[:space:]]/ { print NR; f=1; exit } END { if (!f) print NR + 1 }' "$PATCH")"
  for ((i = S1 + 4; i < BOUND; i++)); do
    l="$(line_at "$i")"
    if [ -n "$l" ]; then
      abort "insert 段第 $i 行是额外内容（段后只允许空行）：[$l]"
    fi
  done
  E1=$((BOUND - 1))
  while [ "$E1" -gt "$S1" ] && [ -z "$(line_at "$E1")" ]; do E1=$((E1 - 1)); done
  echo "== insert 段：第 ${S1}–${E1} 行，白名单校验通过"
else
  echo "== 未找到 insert 段"
fi

# ── 2. 顶层 config 行：前两行精确，后面只允许缩进的 config ───────────────
S2=""
E2=""
TOPS="$(grep -nxF -- "- id: $ENTRY_ID" "$PATCH" | cut -d: -f1 || true)"
if [ -n "${TOPS:-}" ]; then
  CNT="$(printf '%s\n' "$TOPS" | grep -c . || true)"
  [ "$CNT" -eq 1 ] || abort "找到 $CNT 条顶层 $ENTRY_ID 行，拒绝自动删除"
  S2="$TOPS"
  [ "$(line_at $((S2 + 1)))" = "  name: $PKG" ] || abort "第 $((S2 + 1)) 行必须是两空格缩进的 name: $PKG"
  # 边界只认下一个顶格 `- ` 条目（或文件末尾）。顶格注释不是边界——
  # 它后面可能还跟着属于本块的缩进内容，那种结构无法安全判定，必须拒绝。
  E2="$(awk -v s="$S2" 'NR > s && $0 ~ /^-[[:space:]]/ { print NR - 1; f=1; exit } END { if (!f) print NR }' "$PATCH")"
  while [ "$E2" -gt "$S2" ] && [ -z "$(line_at "$E2")" ]; do E2=$((E2 - 1)); done
  # 块内只要求“缩进”；允许角色数组里的 `- id:`（configEditor 的正常输出形态）
  for ((i = S2 + 2; i <= E2; i++)); do
    l="$(line_at "$i")"
    if [ -n "$l" ] && [[ "$l" != [[:space:]]* ]]; then
      abort "顶层块第 $i 行不是缩进内容（疑似注释或结构异常）：[$l]"
    fi
  done
  echo "== 顶层 config 行：第 ${S2}–${E2} 行，结构校验通过"
else
  echo "== 未找到顶层 config 行"
fi

# ── 3. 两段不得重叠 ──────────────────────────────────────────────────────
if [ -n "$S1" ] && [ -n "$S2" ]; then
  if [ "$S2" -ge "$S1" ] && [ "$S2" -le "$E1" ]; then abort "两段范围重叠"; fi
  if [ "$S1" -ge "$S2" ] && [ "$S1" -le "$E2" ]; then abort "两段范围重叠"; fi
fi

# ── 4. 展示将删除的内容 ──────────────────────────────────────────────────
if [ -n "$S1" ]; then echo "-- insert 段 --"; sed -n "${S1},${E1}p" "$PATCH"; fi
if [ -n "$S2" ]; then echo "-- 顶层 config 行 --"; sed -n "${S2},${E2}p" "$PATCH" | head -8; fi

if [ "$MODE" = "dry-run" ]; then
  echo "== dry-run：未修改任何文件"
if [ -e "$DST" ]; then echo "   模块目录仍存在（dry-run 不删除）：$DST"; fi
  if [ -n "$BASELINE" ]; then
    echo "   （dry-run 不做基线比对，避免误解为已校验）"
  fi
  exit 0
fi

# ── 5. 生成临时文件（同目录、继承权限）并替换 ────────────────────────────
TOTAL="$(line_count)"
NO_FINAL_NEWLINE=0
if [ -n "$(tail -c 1 "$PATCH" 2>/dev/null || true)" ]; then NO_FINAL_NEWLINE=1; fi

TMP="$(mktemp "$(dirname "$PATCH")/.patch-uninstall.XXXXXX")"
TMP_OUT="${TMP}.out"
trap 'rm -f "$TMP" "$TMP_OUT"' EXIT

cp -p "$PATCH" "$TMP"

if [ -n "$S1" ] && [ -n "$S2" ]; then
  awk -v a="$S1" -v b="$E1" -v c="$S2" -v d="$E2" 'NR < a || NR > b { if (NR < c || NR > d) print }' "$TMP" > "$TMP_OUT"
elif [ -n "$S1" ]; then
  awk -v a="$S1" -v b="$E1" 'NR < a || NR > b' "$TMP" > "$TMP_OUT"
elif [ -n "$S2" ]; then
  awk -v a="$S2" -v b="$E2" 'NR < a || NR > b' "$TMP" > "$TMP_OUT"
else
  cp -p "$TMP" "$TMP_OUT"
fi

# 原文件无末尾换行、且**确实重建过**、且被删段不含文件末尾 → 截掉 awk 补上的那个换行
HAS_SECTIONS=0
if [ -n "$S1" ] || [ -n "$S2" ]; then HAS_SECTIONS=1; fi

DELETED_END=0
if [ -n "$E1" ]; then DELETED_END=$E1; fi
if [ -n "$E2" ] && [ "$E2" -gt "$DELETED_END" ]; then DELETED_END=$E2; fi

if [ "$HAS_SECTIONS" = "1" ] && [ "$NO_FINAL_NEWLINE" = "1" ] && [ "$DELETED_END" -lt "$TOTAL" ] && [ -s "$TMP_OUT" ]; then
  BYTES="$(wc -c < "$TMP_OUT")"
  BYTES="$((BYTES))"
  SZ=$((BYTES - 1))
  if [ "$SZ" -ge 0 ]; then
    head -c "$SZ" "$TMP_OUT" > "${TMP_OUT}.trim"
    mv "${TMP_OUT}.trim" "$TMP_OUT"
  fi
fi

# 删除前先检查候选结果：若仍有 persona-manager 相关行，说明存在不符合白名单的
# 注册形态（例如 `- id: 'persona-manager'` 带引号）。此时不得替换、不得删目录。
if grep -q "persona-manager" "$TMP_OUT" 2>/dev/null; then
  echo "ERROR: 删除候选结果里仍有 persona-manager 相关行，可能存在未识别的注册形态：" >&2
  grep -n "persona-manager" "$TMP_OUT" | head -5 >&2
  echo "已中止，未替换 patch、未删除模块目录。" >&2
  exit 1
fi

# 基线作为**前置门槛**：先比对临时结果，不一致就不替换、不删目录。
if [ -n "$BASELINE" ]; then
  if ! diff -q "$BASELINE" "$TMP_OUT" >/dev/null; then
    echo "ERROR: 卸载结果与基线不一致，已中止（patch 与模块目录均未改动）" >&2
    diff "$BASELINE" "$TMP_OUT" | head -20 >&2
    exit 1
  fi
  echo "== 基线前置比对通过（此时尚未替换）"
fi

# 写回 TMP（保留其权限），再整体替换
cat "$TMP_OUT" > "$TMP"
mv "$TMP" "$PATCH"
echo "== patch 已更新"

# ── 6. 模块目录 ──────────────────────────────────────────────────────────
DIR_STATUS="not-present"
if [ -d "$DST" ]; then
  if [ "$CLEAN_DIRS" = "1" ]; then
    rm -rf "$DST"
    DIR_STATUS="removed"
    echo "== 已删除模块目录"
  else
    DIR_STATUS="kept"
    echo "!! 模块目录未删除（未指定 --force-clean-dirs）：$DST"
  fi
else
  echo "== 模块目录不存在"
fi

# ── 7. 残留与基线 ────────────────────────────────────────────────────────
LEFT="$(grep -c "persona-manager\|dsh-persona-manager" "$PATCH" 2>/dev/null || true)"
echo "== 残留检查：patch 相关行数 ${LEFT:-0}（应为 0）"

EXIT=0
if [ "${LEFT:-0}" != "0" ]; then echo "!! patch 仍有残留" >&2; EXIT=1; fi
if [ "$DIR_STATUS" = "kept" ]; then echo "!! 卸载不完整：模块目录仍在" >&2; EXIT=1; fi

if [ -n "$BASELINE" ]; then
  if diff -q "$BASELINE" "$PATCH" >/dev/null; then
    echo "== 基线比对：✅ 逐字节一致"
  else
    echo "== 基线比对：❌ 存在差异（替换后才出现，说明写入阶段出错）" >&2
    diff "$BASELINE" "$PATCH" | head -20 >&2
    EXIT=1
  fi
fi

exit "$EXIT"
```

---

## `docs/INSTALL-CONTRACT.md`

```markdown
# 装 / 卸契约

> 安装器与卸载器必须共用这一份定义。任何一侧改动都要同步另一侧和测试。

## 1. 包与条目

| 项 | 值 |
|---|---|
| npm 包名 | `dsh-persona-manager` |
| Loader entry id | `persona-manager` |
| 安装的模块目录 | `$PROFILE/node_modules/dsh-persona-manager/` |
| 安装到模块目录的内容 | `package.json` + `src/` |
| 注册方式 | profile patch 里的 `- insert:` 段（非 bundle） |

> 选择 insert 而非 bundle：与原插件 `dsh-cosplay` 的实际行为一致（它也是 bundle 内 insert），
> 且不要求改 profile 的 `package.json` bundles 列表。bundle 化的收益是"可发布、可版本化"，
> 与"避免重复条目"无关——configEditor 无论哪种注册方式都会把配置写成新的顶层行。

## 2. insert 段的确切字节

安装器**只**追加以下 4 行（行尾 `\n`），紧接在文件末尾：

```
# ── dsh-persona-manager 注册段 ──
- insert:
    - id: persona-manager
      name: dsh-persona-manager
```

约束：

- **前面不加空行**。卸载器不吞前置空行，因此"安装加空行"会破坏逐字节还原。
- 段的下一行必须是**顶格行或文件末尾**。安装器不写多余内容。
- 文件必须**以换行结尾**。否则追加会粘到原末行，安装器直接拒绝并提示先规范化。

## 3. 顶层 config 行（不由安装器写入）

首次 `settings.update` 后，`configEditor` 会在 profile patch 里新建：

```
- id: persona-manager
  name: dsh-persona-manager
  config:
    …本插件 Config 的字段…
```

- 这一块**不是安装器写的**，格式由 `configEditor` 决定；
- 其确切形态（缩进、数组序列化、字段顺序）**尚未在真实链路验证**，阶段 2b 会拿到实例；
- 卸载器对它只做保守校验：前两行精确匹配、块内只允许缩进行、块内允许角色数组的 `- id:`。

## 4. 卸载允许的边界

| 区域 | 允许 | 拒绝 |
|---|---|---|
| insert 段 | 恰好 4 行白名单 + 其后到顶层边界只允许空行 | 空行后还有任何非空行（含 flow 形式 `- {id: …}`） |
| 顶层 config 行 | 前两行精确 + 其余全部缩进 | 块内出现顶格行 |
| 重复段 | — | 段首或顶层行出现多于一次 |
| 两段重叠 | — | 范围相交 |
| 文件末尾 | 保留原换行状态 | — |

## 5. `--baseline` 是完整文件门槛

卸载器在**替换 patch 之前**用它比对临时结果：

- 一致 → 替换、继续删模块目录；
- 不一致 → **不替换、不删目录**，退出码非零。

因此安装之后只要 patch 里出现任何其他合法变化（例如用户又装了别的插件），
`--baseline` 就会拒绝卸载。这是**预期行为**：它保护的是"卸载后必须回到安装前那一份字节"。
日常卸载可以不带 `--baseline`。

**`--dry-run` 的承诺边界**：

| 侧 | `--dry-run` 行为 |
|---|---|
| 安装器 | 检查基线**存在且内容一致**，只打印将追加的内容，不备份、不建目录 |
| 卸载器 | 只检查基线**文件存在**，**不比对内容**（尚未生成临时结果，无从比对），并明确打印"不做基线比对" |

两侧措辞不同是有意的：安装侧能在写前比对，卸载侧不能。不要把"完整文件门槛"这句话套到卸载的 dry-run 上。

## 5.1 并发假设

两个脚本都假设**安装/卸载期间没有其他进程同时修改该 profile 的 patch**：

- 备份的 `while [ -e ]` 只是单进程内的避免覆盖，不是独占创建；
- `mv` 替换到写入完成之间存在中断窗口；
- 因此**不**把"patch + 模块目录"视为可整体原子回滚的操作。

若安装期间 DSH 正在运行并写入同一 profile，结果不在保证范围内。

## 6. 安装器前置条件（任一不满足则不改动任何文件）

1. `package.json` 与 `src/index.js` 存在；
2. profile patch 存在且可读；
3. patch **以换行结尾**；
4. patch 里没有 `persona-manager` 的 insert 段或顶层行；
5. `node_modules/dsh-persona-manager` 不存在；
6. `--baseline` 指定的文件（若提供）存在。

## 7. 回滚语义

- 复制模块目录失败 → 删除已复制的目录；
- 替换 patch 失败 → 用备份还原；
- 回滚不完整时打印手工恢复命令，退出码非零；
- 回滚**不能**把 patch 与模块目录作为一个原子操作整体回滚。

## 8. 身份识别的边界（重要）

脚本对注册条目的识别是**文本白名单 + 残留检查**，不是 YAML 解析器：

| 能力 | 有 | 没有 |
|---|---|---|
| 精确行匹配（`- id: persona-manager`） | ✅ | |
| 带引号等其他写法 | ✅ 会被残留检查拒绝 | 不能安全删除 |
| 双引号字符串里的转义字符 | | ❌ 未覆盖 |
| 任意合法 YAML 表达 | | ❌ 不保证 |

因此：

- 安装侧用**宽松 grep**（任何 `persona-manager` 字样都拒绝安装）；
- 卸载侧用**宽松残留检查**（删除候选结果里仍有该字样就中止）；
- **不明注册必须人工审查**，脚本只负责"保守拒绝"，不负责"理解 YAML"。

**`--dry-run` 的额外限制**：卸载的 dry-run 在"候选残留检查"之前返回，所以
**dry-run 成功不代表实际卸载一定能通过该检查**。真实卸载前应先看 dry-run 输出，
再核对实际 patch。
```

---

## `scripts/run-install-tests.sh`

```bash
#!/usr/bin/env bash
# 装卸联合测试（合成 profile，不碰真实 profile）
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/cmp-install.XXXXXX")"
PASS=0
FAIL=0

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

run_case() {
  local name="$1"; shift
  echo ""; echo "── $name"
  if "$@"; then PASS=$((PASS + 1)); echo "   PASS"; else FAIL=$((FAIL + 1)); echo "   FAIL"; fi
}

md5_of() { md5sum "$1" | cut -d' ' -f1; }

# 建一个只有基础条目的合成 profile
new_profile() {
  local name="$1"
  local d="$WORK/$name"
  mkdir -p "$d"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: base
  name: base
  config:
    keep: me
YAML
  echo "$d"
}

# 1. 安装后 patch 末尾必须是契约规定的 4 行
case_install_shape() {
  local d; d="$(new_profile shape)"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  local tail4
  tail4="$(tail -n 4 "$d/cordis.patch.yml")"
  local expect
  expect="$(printf '%s\n' "# ── dsh-persona-manager 注册段 ──" "- insert:" "    - id: persona-manager" "      name: dsh-persona-manager")"
  [ "$tail4" = "$expect" ] || return 1
  [ -d "$d/node_modules/dsh-persona-manager/src" ]
}

# 2. 安装 → 卸载 → 逐字节回到原文件
case_install_uninstall_roundtrip() {
  local d; d="$(new_profile roundtrip)"
  cp "$d/cordis.patch.yml" "$d/orig.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  diff -q "$d/orig.yml" "$d/cordis.patch.yml" >/dev/null
}

# 3. 末尾无换行 → 安装拒绝，文件不变
case_no_trailing_newline_rejected() {
  local d; d="$(new_profile nonewline)"
  printf -- '- id: base\n  name: base' > "$d/cordis.patch.yml"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ]
}

# 4. 目标目录已存在 → 拒绝且不改 patch
case_existing_target_rejected() {
  local d; d="$(new_profile existtarget)"
  mkdir -p "$d/node_modules/dsh-persona-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 5. 重复安装 → 拒绝
case_double_install_rejected() {
  local d; d="$(new_profile double)"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 6. dry-run 不建目录、不备份、不改文件
case_dryrun_no_side_effects() {
  local d; d="$(new_profile dryrun)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" --dry-run >/dev/null 2>&1 || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ] || return 1
  local backups; backups="$(ls "$d"/cordis.patch.yml.install.* 2>/dev/null | wc -l)"
  [ "$backups" = "0" ]
}

# 7. 安装后用户追加自己的条目 → 不带 baseline 卸载正常
case_user_appends_then_uninstall() {
  local d; d="$(new_profile append)"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  printf -- '- id: user-added\n  name: user-plugin\n' >> "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  grep -q 'id: user-added' "$d/cordis.patch.yml" || return 1
  local left; left="$(grep -c 'persona-manager' "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ]
}

# 8. 安装后用户追加条目 + baseline → 卸载按契约拒绝（完整文件门槛）
case_baseline_blocks_after_append() {
  local d; d="$(new_profile appendbase)"
  cp "$d/cordis.patch.yml" "$d/baseline.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  printf -- '- id: user-added\n  name: user-plugin\n' >> "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$d/baseline.yml" --force-clean-dirs >/dev/null 2>&1
  local code=$?
  [ "$code" -ne 0 ] || return 1
  # 门槛拦截后：补丁未被替换，模块目录仍在
  grep -q 'persona-manager' "$d/cordis.patch.yml" || return 1
  [ -d "$d/node_modules/dsh-persona-manager" ]
}

# 9. 缺源文件 → 拒绝
case_missing_source_rejected() {
  local d; d="$(new_profile missingsrc)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  # 用一个不含 package.json 的假源目录
  local fake; fake="$WORK/fakesrc"
  mkdir -p "$fake/scripts"
  cp "$HERE/install.sh" "$fake/scripts/install.sh"
  DSH_PROFILE_DIR="$d" bash "$fake/scripts/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 10. 复制后失败 → 回滚：模块目录被删、patch 不变
case_rollback_after_copy() {
  local d; d="$(new_profile rollbackcopy)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  INSTALL_TEST_FAIL_AFTER_COPY=1 DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ]
}

# 11. 追加后失败（替换前）→ 回滚：patch 不变、模块目录被删
case_rollback_after_append() {
  local d; d="$(new_profile rollbackappend)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  INSTALL_TEST_FAIL_AFTER_APPEND=1 DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ] || return 1
  # 不应留下临时文件
  local tmps; tmps="$(ls "$d"/.patch-install.* 2>/dev/null | wc -l)"
  [ "$tmps" = "0" ]
}

# 12. 回滚后 patch 仍可再次正常安装（环境干净）
case_retry_after_rollback() {
  local d; d="$(new_profile retry)"
  INSTALL_TEST_FAIL_AFTER_COPY=1 DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  tail -n 1 "$d/cordis.patch.yml" | grep -q 'keep: me'
}

# 13. 基线不匹配 → 在任何写操作前拒绝，无副作用
case_baseline_precheck() {
  local d; d="$(new_profile basepre)"
  cp "$d/cordis.patch.yml" "$d/wrong.yml"
  echo "extra: 1" >> "$d/wrong.yml"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" --baseline "$d/wrong.yml" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ] || return 1
  local backups; backups="$(ls "$d"/cordis.patch.yml.install.* 2>/dev/null | wc -l)"
  [ "$backups" = "0" ]
}

# 14. 备份同名冲突不覆盖：先预创建与本次同名的备份，检查其内容未被改写
case_backup_no_overwrite() {
  local d; d="$(new_profile backups)"
  # 预创建当前秒可能用到的备份名，写入哨兵内容
  local stamp; stamp="$(date +%Y%m%d-%H%M%S)"
  echo "SENTINEL" > "$d/cordis.patch.yml.install.$stamp"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  # 哨兵文件必须原样保留（说明安装器换了名字，没有覆盖）
  [ "$(cat "$d/cordis.patch.yml.install.$stamp")" = "SENTINEL" ] || return 1
  # 且确实产生了另一份备份
  local count; count="$(ls "$d"/cordis.patch.yml.install.* 2>/dev/null | wc -l)"
  [ "$count" -ge 2 ]
}

# 14b. 空 patch → 拒绝
case_empty_patch_rejected() {
  local d; d="$(new_profile emptypatch)"
  : > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ -f "$d/cordis.patch.yml" ] && [ ! -s "$d/cordis.patch.yml" ] || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ]
}

# 15. 源缺传递依赖文件 → 拒绝，且不改 patch、不建目录
case_source_integrity() {
  local d; d="$(new_profile srcint)"
  local fake; fake="$WORK/fakesrc2"
  mkdir -p "$fake/scripts" "$fake/src"
  cp "$HERE/install.sh" "$fake/scripts/install.sh"
  cp "$ROOT/package.json" "$fake/package.json"
  cp "$ROOT/src/index.js" "$fake/src/index.js"   # 只放入口，缺 runtime/tools 等
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$fake/scripts/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ]
}

# 14c. 固定时间戳的备份冲突：必须生成带序号的另一份，哨兵内容不变
case_backup_conflict_fixed_stamp() {
  local d; d="$(new_profile fixedstamp)"
  echo "SENTINEL" > "$d/cordis.patch.yml.install.FIXED"
  INSTALL_TEST_STAMP=FIXED DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  [ "$(cat "$d/cordis.patch.yml.install.FIXED")" = "SENTINEL" ] || return 1
  [ -f "$d/cordis.patch.yml.install.FIXED-1" ]
}

# 18. 带引号的已有注册 → 安装器保守拒绝
case_quoted_id_blocks_install() {
  local d; d="$(new_profile quotedid)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: 'persona-manager'
  name: dsh-persona-manager
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ]
}

mkdir -p "$WORK"
run_case "安装后 patch 末尾 4 行符合契约" case_install_shape
run_case "安装 → 卸载 → 逐字节还原" case_install_uninstall_roundtrip
run_case "末尾无换行 → 安装拒绝且文件不变" case_no_trailing_newline_rejected
run_case "目标目录已存在 → 拒绝" case_existing_target_rejected
run_case "重复安装 → 拒绝" case_double_install_rejected
run_case "dry-run 无副作用" case_dryrun_no_side_effects
run_case "用户追加条目后不带 baseline 可正常卸载" case_user_appends_then_uninstall
run_case "用户追加后带 baseline → 按契约拒绝卸载" case_baseline_blocks_after_append
run_case "缺源文件 → 拒绝" case_missing_source_rejected
run_case "复制后失败 → 回滚：目录删除 + patch 不变" case_rollback_after_copy
run_case "追加后失败 → 回滚：patch 不变 + 无临时残留" case_rollback_after_append
run_case "回滚后可再次正常安装并卸载" case_retry_after_rollback
run_case "基线不匹配 → 写前拒绝，无副作用" case_baseline_precheck
run_case "备份同名冲突不覆盖（哨兵预创建）" case_backup_no_overwrite
run_case "空 patch → 拒绝安装" case_empty_patch_rejected
run_case "固定时间戳的备份冲突 → 不覆盖哨兵" case_backup_conflict_fixed_stamp
run_case "带引号的已有注册 → 保守拒绝安装" case_quoted_id_blocks_install
run_case "缺传递依赖源码 → 拒绝安装" case_source_integrity

echo ""
echo "======================================"
echo "PASS=$PASS  FAIL=$FAIL"
[ "$FAIL" -eq 0 ] && { echo "ALL PASS"; exit 0; }
echo "SOME FAILED"; exit 1
```

---

## `scripts/run-uninstall-tests.sh`

```bash
#!/usr/bin/env bash
# 卸载器离线测试（合成 patch，不碰真实 profile）
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
FIX="$HERE/test-fixture"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/cmp-uninstall.XXXXXX")"
PASS=0
FAIL=0

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

run_case() {
  local name="$1"; shift
  echo ""; echo "── $name"
  if "$@"; then PASS=$((PASS + 1)); echo "   PASS"; else FAIL=$((FAIL + 1)); echo "   FAIL"; fi
}

md5_of() { md5sum "$1" | cut -d' ' -f1; }

case_dir() {
  local name="$1" fixture="${2:-}"
  local d="$WORK/$name"
  mkdir -p "$d"
  [ -n "$fixture" ] && cp "$FIX/$fixture" "$d/cordis.patch.yml"
  echo "$d"
}

# 1. 正常卸载 → 与基线一致
case_normal() {
  local d; d="$(case_dir normal installed.yml)"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$FIX/baseline.yml" >/dev/null 2>&1 || return 1
  diff -q "$FIX/baseline.yml" "$d/cordis.patch.yml" >/dev/null
}

# 2. --dry-run 绝对只读（即使带 --baseline），且退出码为 0
case_dryrun_readonly() {
  local d; d="$(case_dir dryrun installed.yml)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --dry-run --baseline "$FIX/baseline.yml" >/dev/null 2>&1
  local code=$?
  [ "$code" -eq 0 ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 3. 参数顺序无关：--baseline 在前也仍然只读
case_dryrun_readonly_reordered() {
  local d; d="$(case_dir reorder installed.yml)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$FIX/baseline.yml" --dry-run >/dev/null 2>&1
  local code=$?
  [ "$code" -eq 0 ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 4. insert 段含其他插件 → 中止且文件不变
case_foreign_entry() {
  local d; d="$(case_dir foreign)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: base
  name: base
# ── dsh-persona-manager 注册段 ──
- insert:
    - id: persona-manager
      name: dsh-persona-manager
    - id: some-other-plugin
      name: some-other-plugin
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 5. 顶层行结构错误 → 中止且文件不变（重点：不能在删完 insert 之后才报错）
case_bad_top_after_insert() {
  local d; d="$(case_dir badtop)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: base
  name: base
# ── dsh-persona-manager 注册段 ──
- insert:
    - id: persona-manager
      name: dsh-persona-manager
- id: persona-manager
  name: WRONG-NAME
  config:
    enabled: true
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 6. 重复段 → 中止
case_duplicate_segments() {
  local d; d="$(case_dir dup)"
  cat > "$d/cordis.patch.yml" <<'YAML'
# ── dsh-persona-manager 注册段 ──
- insert:
    - id: persona-manager
      name: dsh-persona-manager
# ── dsh-persona-manager 注册段 ──
- insert:
    - id: persona-manager
      name: dsh-persona-manager
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 7. 未指定 --force-clean-dirs → 报告未删目录且退出码非零
case_dir_kept_nonzero() {
  local d; d="$(case_dir dirkept installed.yml)"
  mkdir -p "$d/node_modules/dsh-persona-manager"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1
  local code=$?
  [ "$code" != "0" ] || return 1
  [ -d "$d/node_modules/dsh-persona-manager" ] || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  [ ! -d "$d/node_modules/dsh-persona-manager" ] || return 1
}

# 8. 无末尾换行也能处理
case_no_trailing_newline() {
  local d; d="$(case_dir nonewline)"
  printf -- '- id: base\n  name: base\n# ── dsh-persona-manager 注册段 ──\n- insert:\n    - id: persona-manager\n      name: dsh-persona-manager' > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  local left; left="$(grep -c "persona-manager" "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ]
}

# 9. 缺失基线文件 → 在任何写操作之前报错，patch 字节不变
case_missing_baseline() {
  local d; d="$(case_dir nobase installed.yml)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$WORK/does-not-exist.yml" >/dev/null 2>&1
  local code=$?
  [ "$code" -ne 0 ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 10. 无段可删 → 正常退出，文件不变
case_nothing_to_remove() {
  local d; d="$(case_dir nothing baseline.yml)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 11. 保留原文件权限（0600 不应变成 0644）
case_permission_preserved() {
  local d; d="$(case_dir perms installed.yml)"
  chmod 600 "$d/cordis.patch.yml" 2>/dev/null || return 0   # 平台不支持则跳过
  local before; before="$(stat -c %a "$d/cordis.patch.yml" 2>/dev/null || echo '')"
  [ -n "$before" ] || return 0
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  local after; after="$(stat -c %a "$d/cordis.patch.yml" 2>/dev/null || echo '')"
  [ "$before" = "$after" ]
}

# 12. 保留末行无换行：删除中间段后，文件最后一行仍无换行
case_keep_final_newline_state() {
  local d; d="$(case_dir nonewline-keep)"
  # 末行无换行，删除段在中间
  printf -- '- id: a\n  name: a\n# ── dsh-persona-manager 注册段 ──\n- insert:\n    - id: persona-manager\n      name: dsh-persona-manager\n- id: z\n  name: z' > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  # 删除后末行应是 "  name: z" 且无换行
  local last
  last="$(tail -c 1 "$d/cordis.patch.yml" | od -An -c | tr -d ' \n')"
  [ "$last" != "\\n" ]
}

# 13. 基线不一致 → 前置门槛拦截：patch 不变、模块目录也不删
case_baseline_mismatch_blocks_all() {
  local d; d="$(case_dir mismatch installed.yml)"
  mkdir -p "$d/node_modules/dsh-persona-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$FIX/baseline-wrong.yml" --force-clean-dirs >/dev/null 2>&1
  local code=$?
  [ "$code" -ne 0 ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ -d "$d/node_modules/dsh-persona-manager" ]
}

# 14. 无段可删 + 末行无换行 → 必须逐字节不变（不能截掉最后一个字符）
case_no_sections_no_newline() {
  local d; d="$(case_dir noop-nonewline)"
  printf -- '- id: a\n  name: a' > "$d/cordis.patch.yml"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 15. 空行后面还藏着其他 insert 项 → 中止
case_blank_line_bypass() {
  local d; d="$(case_dir blankbypass)"
  cat > "$d/cordis.patch.yml" <<'YAML'
# ── dsh-persona-manager 注册段 ──
- insert:
    - id: persona-manager
      name: dsh-persona-manager

    - {id: another-plugin, name: another-plugin}
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 16. config 块含角色数组（缩进的 - id:）→ 正常卸载，不能被误判为额外 id
case_role_array_in_config() {
  local d; d="$(case_dir rolearray)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: base
  name: base
- id: persona-manager
  name: dsh-persona-manager
  config:
    enabled: true
    roles:
      - id: whale
        name: 鲸鲸
YAML
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  local left; left="$(grep -c "persona-manager" "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ]
}

# 17. 注释后还挂着其他插件条目 → 拒绝（注释不是合法边界）
case_comment_boundary() {
  local d; d="$(case_dir commentbound)"
  cat > "$d/cordis.patch.yml" <<'YAML'
# ── dsh-persona-manager 注册段 ──
- insert:
    - id: persona-manager
      name: dsh-persona-manager
# 其他插件
    - id: other
      name: other-plugin
YAML
  mkdir -p "$d/node_modules/dsh-persona-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ -d "$d/node_modules/dsh-persona-manager" ]
}

# 18. 顶层 name 行顶格（缺缩进）→ 拒绝
case_top_name_indent() {
  local d; d="$(case_dir topindent)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: persona-manager
name: dsh-persona-manager
  config:
    enabled: true
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 19. 顶层块里夹注释（顶格）→ 拒绝，patch 与模块目录均不变
case_top_comment_boundary() {
  local d; d="$(case_dir topcomment)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: persona-manager
  name: dsh-persona-manager
# 配置说明
  config:
    enabled: true
YAML
  mkdir -p "$d/node_modules/dsh-persona-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ -d "$d/node_modules/dsh-persona-manager" ]
}

# 20. 带引号的 id（`- id: 'persona-manager'`）→ 无法识别，必须在替换/删目录前拒绝
case_quoted_id_residue() {
  local d; d="$(case_dir quotedid)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: 'persona-manager'
  name: dsh-persona-manager
  config:
    enabled: true
YAML
  mkdir -p "$d/node_modules/dsh-persona-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ -d "$d/node_modules/dsh-persona-manager" ]
}

mkdir -p "$WORK"
run_case "正常卸载 → 与基线逐字节一致" case_normal
run_case "dry-run + baseline 只读" case_dryrun_readonly
run_case "dry-run 参数顺序无关，仍只读" case_dryrun_readonly_reordered
run_case "insert 段含其他插件 → 中止且文件不变" case_foreign_entry
run_case "顶层行结构错误 → 中止且文件不变" case_bad_top_after_insert
run_case "重复段 → 中止" case_duplicate_segments
run_case "未指定 --force-clean-dirs → 报告未删且非零" case_dir_kept_nonzero
run_case "无末尾换行也能处理" case_no_trailing_newline
run_case "缺基线文件 → 写前报错且文件不变" case_missing_baseline
run_case "无段可删 → 文件不变" case_nothing_to_remove
run_case "保留原文件权限" case_permission_preserved
run_case "保留末行无换行状态" case_keep_final_newline_state
run_case "基线不一致 → 不替换也不删目录" case_baseline_mismatch_blocks_all
run_case "无段 + 无末尾换行 → 逐字节不变" case_no_sections_no_newline
run_case "空行后藏其他 insert 项 → 中止" case_blank_line_bypass
run_case "config 含角色数组 → 正常卸载" case_role_array_in_config
run_case "注释后挂其他插件条目 → 拒绝" case_comment_boundary
run_case "顶层 name 顶格（缺缩进）→ 拒绝" case_top_name_indent
run_case "顶层块内夹顶格注释 → 拒绝" case_top_comment_boundary
run_case "带引号 id（未识别形态）→ 拒绝且目录不删" case_quoted_id_residue

echo ""
echo "======================================"
echo "PASS=$PASS  FAIL=$FAIL"
[ "$FAIL" -eq 0 ] && { echo "ALL PASS"; exit 0; }
echo "SOME FAILED"; exit 1
```
