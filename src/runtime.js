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
  const hiddenRaw = readRef(config?.hiddenPresets, 'hiddenPresets')
  const orderRaw = readRef(config?.presetOrder, 'presetOrder')
  const adminRaw = readRef(config?.adminPresets, 'adminPresets')
  const toolAccessRaw = readRef(config?.toolAccess, 'toolAccess')
  const uiViewRaw = readRef(config?.uiView, 'uiView')
  const titlesRaw = readRef(config?.presetTitles, 'presetTitles')
  const guideRaw = readRef(config?.guideHidden, 'guideHidden')
  const showIdsRaw = readRef(config?.showPresetIds, 'showPresetIds')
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
    // 缺失按 inherit 处理：新建预设以聊天类为主，漏注入（角色不在场）比误注入更容易被立刻发现。
    defaultPolicy: defaultPolicy === 'exclude' ? 'exclude' : 'inherit',
    activeRoleId: typeof activeRoleId === 'string' ? activeRoleId : '',
    roles: Array.isArray(rolesRaw) ? rolesRaw : [],
    agentPolicies: Array.isArray(policiesRaw) ? policiesRaw : [],
    hiddenPresets: Array.isArray(hiddenRaw) ? hiddenRaw.filter((id) => typeof id === 'string') : [],
    presetOrder: Array.isArray(orderRaw) ? orderRaw.filter((id) => typeof id === 'string') : [],
    adminPresets: Array.isArray(adminRaw) ? adminRaw.filter((id) => typeof id === 'string') : [],
    toolAccess: toolAccessRaw === 'managed' ? 'managed' : 'open',
    uiView: uiViewRaw === 'presets' ? 'presets' : 'roles',
    guideHidden: guideRaw === true,
    showPresetIds: showIdsRaw === true,
    presetTitles: Array.isArray(titlesRaw)
      ? titlesRaw.filter((entry) => entry && typeof entry.presetId === 'string' && entry.presetId !== '' && typeof entry.title === 'string' && entry.title !== '')
      : [],
    migration: readRef(config?.migration, 'migration') ?? {},
    issues,
  }
}

/** 角色是否在回收站里（软删除）。 */
export function isRoleDeleted(role) {
  return typeof role?.deletedAt === 'string' && role.deletedAt !== ''
}

/** 当前激活角色（不存在或已软删除返回 null）。 */
export function findActiveRole(state) {
  if (!state || typeof state.activeRoleId !== 'string' || state.activeRoleId === '') return null
  const role = state.roles.find((item) => item && item.id === state.activeRoleId) ?? null
  if (role === null || isRoleDeleted(role)) return null
  return role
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
export function resolvePresetId({ registry, session, agent } = {}) {
  // 0.3.0 起 systemPrompt 的 AssembleContext 只给 session（不再给 agent），
  // 而 Agent 的公开类型只剩 id；两代入口都接受，取到 Session 即可。
  const target = session ?? agent?.session
  if (target === undefined || target === null) return UNDETERMINED
  if (registry === undefined || registry === null) return UNDETERMINED
  try {
    const value = registry.presetForSession(target)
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
    if (!decision.inherit) {
      // 被排除的 Agent 可以有专属配置：优先角色卡，其次纯文本提示词，都没有则不注入。
      if (decision.card !== null && typeof decision.card === 'object') {
        try {
          const cardStyle = decision.cardThinking === 'neutral' || decision.cardThinking === 'role'
            ? decision.cardThinking
            : state.thinkingStyle
          const rendered = render(decision.card, cardStyle)
          if (typeof rendered === 'string' && rendered !== '') return rendered
        } catch {
          /* 落到 prompt */
        }
      }
      if (typeof decision.prompt === 'string' && decision.prompt !== '') return decision.prompt
      return ''
    }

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
