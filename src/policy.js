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
    if (entry.prompt !== undefined && typeof entry.prompt !== 'string') {
      issues.push({ index, reason: 'invalid-prompt', actual: typeof entry.prompt })
    }
    if (entry.card !== undefined && (entry.card === null || typeof entry.card !== 'object' || Array.isArray(entry.card))) {
      issues.push({ index, reason: 'invalid-card', actual: typeof entry.card })
    }
    if (entry.cardThinking !== undefined && entry.cardThinking !== 'neutral' && entry.cardThinking !== 'role') {
      issues.push({ index, reason: 'invalid-cardThinking', actual: String(entry.cardThinking) })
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

  if (policy === POLICY_EXCLUDE) {
    // exclude 可以携带自己的内容：
    //   card   —— 一张精简角色卡（按 renderPersona 渲染，优先级最高）
    //   prompt —— 一段纯文本提示词
    // 都没有则完全不注入。
    const entry = matches.length === 1 ? matches[0] : null
    const prompt = typeof entry?.prompt === 'string' ? entry.prompt.trim() : ''
    const card = entry?.card !== null && typeof entry?.card === 'object' && !Array.isArray(entry.card) ? entry.card : null
    const cardThinking = entry?.cardThinking === 'neutral' || entry?.cardThinking === 'role' ? entry.cardThinking : ''
    return { inherit: false, reason: 'explicit-exclude', prompt, card, cardThinking }
  }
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

/**
 * 管理类工具：会改动全局状态或破坏数据（切换角色、增删改卡、导入、迁移）。
 * 只读工具（list / show）不在其中——翻译类 Agent 也应该能查角色库。
 */
export const ADMIN_TOOLS = new Set([
  'persona_switch',
  'persona_upsert',
  'persona_remove',
  'persona_import_v2',
  'persona_migrate_preview',
  'persona_migrate_apply',
])

/**
 * 某个 Agent 是否能看到 / 调用某个工具。
 *
 * 语义：
 *   - 只读工具（list / show）→ 永远可见
 *   - `toolAccess` 不是 'managed' → 不限制（默认，保持历史行为）
 *   - `toolAccess` 是 'managed' → 只有 adminPresets 里的预设能拿到管理工具；
 *     列表为空即全部禁用，身份无法确定同样禁用（fail-closed）
 *
 * 返回 false 时宿主会把这个工具从该 Agent 的工具表里整个移除，
 * 模型既看不到 schema 也调不到，因此这条路径同时省 token。
 */
export function shouldExposeTool({ toolName, presetId, adminPresets, toolAccess = 'open' } = {}) {
  if (!ADMIN_TOOLS.has(toolName)) return true
  if (toolAccess !== 'managed') return true
  if (!Array.isArray(adminPresets) || adminPresets.length === 0) return false
  if (typeof presetId !== 'string' || presetId === '') return false
  return adminPresets.includes(presetId)
}
