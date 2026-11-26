/**
 * typert Remote：浏览器设置页的数据通道。
 *
 * 参考 dsh-cosplay 的实现（0.2.x 形态）：
 *   - Remote 装饰器手工应用到原型（框架走 __esDecorate，这里等价调用）
 *   - host 侧 codec 用 src-json（strict 会被 registry 拒绝：缺 create()）
 *   - client 侧另需 strict，见 client.js
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

/** 以纯 JS 应用 @Remote 装饰器。 */
function markRemoteMethod(proto, methodName) {
  const marker = {
    kind: 'method',
    name: methodName,
    static: false,
    private: false,
    addInitializer(fn) {
      fn.call({})
    },
  }
  try {
    Remote(proto[methodName], marker)
  } catch (error) {
    console.warn(`[persona-manager] Remote marker 失败（${methodName}）: ${error?.message ?? error}`)
  }
}

const srcJsonCodec = (typeSymbol) => ({ mode: 'src-json', typeSymbol })

/** 设置页可用的读写服务（Remote 命名空间 `personaManager`）。 */
export class PersonaManagerRuntime extends TypertRemoteService {
  constructor(ctx, read, write, registry) {
    super(ctx, 'personaManager')
    this._read = read
    this._write = write
    this._registry = registry
  }

  /** 当前所有 Agent 预设（含 DSH 内置；是否显示由 hiddenPresets 控制）。 */
  async getPresets() {
    const registry = typeof this._registry === 'function' ? this._registry() : undefined
    if (registry === undefined || registry === null || typeof registry.list !== 'function') return []
    try {
      const list = await registry.list()
      return (Array.isArray(list) ? list : [])
        .map((row) => ({
          id: typeof row?.id === 'string' ? row.id : String(row?.id ?? ''),
          name: typeof row?.name === 'string' && row.name !== '' ? row.name : String(row?.id ?? ''),
          isDefault: row?.isDefault === true,
        }))
    } catch {
      return []
    }
  }

  async getState() {
    const state = this._read()
    let presets = []
    try {
      presets = await this.getPresets()
    } catch {
      presets = []
    }
    return { ...state, presets }
  }

  async upsertRole(card) {
    const state = this._read()
    return this._write({ roles: upsert(state.roles, card) })
  }

  /** 软删除：只打时间戳，数据留在配置里，可恢复。 */
  async removeRole(id) {
    const state = this._read()
    const target = state.roles.find((role) => role.id === id)
    if (target === undefined) return state
    if (typeof target.deletedAt === 'string' && target.deletedAt !== '') return state
    const deletedAt = new Date().toISOString()
    const roles = state.roles.map((role) => (role.id === id ? { ...role, deletedAt } : role))
    return this._write({ roles, ...(state.activeRoleId === id ? { activeRoleId: '' } : {}) })
  }

  async restoreRole(id) {
    const state = this._read()
    const roles = state.roles.map((role) => (role.id === id ? { ...role, deletedAt: '' } : role))
    return this._write({ roles })
  }

  /** 彻底删除：只在回收站里对单张卡执行。 */
  async purgeRole(id) {
    const state = this._read()
    const roles = state.roles.filter((role) => role.id !== id)
    return this._write({ roles, ...(state.activeRoleId === id ? { activeRoleId: '' } : {}) })
  }

  async setActiveRole(id) {
    return this._write({ activeRoleId: typeof id === 'string' ? id : '' })
  }

  async setEnabled(enabled) {
    return this._write({ enabled: enabled === true })
  }

  async setThinkingStyle(style) {
    return this._write({ thinkingStyle: style === 'role' ? 'role' : 'neutral' })
  }

  async setDefaultPolicy(policy) {
    return this._write({ defaultPolicy: policy === 'exclude' ? 'exclude' : 'inherit' })
  }

  /** 设置/清除某个预设的专属角色卡。card 为 null 表示清除。 */
  async setPresetCard(presetId, card) {
    const state = this._read()
    const id = typeof presetId === 'string' ? presetId.trim() : ''
    if (id === '') throw new Error('presetId 不能为空')
    const rest = state.agentPolicies.filter((entry) => entry.presetId !== id)
    const existing = state.agentPolicies.find((entry) => entry.presetId === id)
    if (existing !== undefined || card !== null) {
      const entry = { presetId: id, policy: 'exclude' }
      if (existing?.prompt !== undefined) entry.prompt = existing.prompt
      if (card !== null && typeof card === 'object') entry.card = card
      rest.push(entry)
    }
    return this._write({ agentPolicies: rest })
  }

  /** 保存用户自定义的预设显示顺序。 */
  async setPresetOrder(order) {
    const list = Array.isArray(order) ? order.filter((id) => typeof id === 'string' && id !== '') : []
    return this._write({ presetOrder: list })
  }

  /** 隐藏/显示某个预设（只影响设置页列表，不影响策略）。 */
  async setPresetHidden(presetId, hidden) {
    const state = this._read()
    const id = typeof presetId === 'string' ? presetId.trim() : ''
    if (id === '') throw new Error('presetId 不能为空')
    const rest = state.hiddenPresets.filter((entry) => entry !== id)
    if (hidden === true) rest.push(id)
    return this._write({ hiddenPresets: rest })
  }

  /** 管理类工具的访问模式：open 不限制；managed 只允许 adminPresets 里的预设。 */
  async setToolAccess(mode) {
    return this._write({ toolAccess: mode === 'managed' ? 'managed' : 'open' })
  }

  /** 把某个预设加入 / 移出管理白名单。 */
  async setAdminPreset(presetId, allowed) {
    const state = this._read()
    const id = typeof presetId === 'string' ? presetId.trim() : ''
    if (id === '') throw new Error('presetId 不能为空')
    const rest = state.adminPresets.filter((entry) => entry !== id)
    if (allowed === true) rest.push(id)
    return this._write({ adminPresets: rest })
  }

  /** 记住上次停留的视图（纯 UI 偏好）。 */
  async setView(view) {
    return this._write({ uiView: view === 'presets' ? 'presets' : 'roles' })
  }

  /** 收起 / 展开首次使用引导。 */
  async setGuideHidden(hidden) {
    return this._write({ guideHidden: hidden === true })
  }

  /** 是否显示模式卡片的内部 id。 */
  async setShowPresetIds(show) {
    return this._write({ showPresetIds: show === true })
  }

  /** 设置专属卡的思考风格；style 传空串表示跟随全局。 */
  async setPresetCardThinking(presetId, style) {
    const state = this._read()
    const id = typeof presetId === 'string' ? presetId.trim() : ''
    if (id === '') throw new Error('presetId 不能为空')
    const rest = state.agentPolicies.filter((entry) => entry.presetId !== id)
    const existing = state.agentPolicies.find((entry) => entry.presetId === id)
    const entry = { presetId: id, policy: 'exclude' }
    if (existing?.prompt !== undefined) entry.prompt = existing.prompt
    if (existing?.card !== undefined && existing.card !== null) entry.card = existing.card
    if (style === 'neutral' || style === 'role') entry.cardThinking = style
    rest.push(entry)
    return this._write({ agentPolicies: rest })
  }

  /** 设置 / 清除某个 Agent 的自定义显示名。传空串即清除，回落自动显示。 */
  async setPresetTitle(presetId, title) {
    const state = this._read()
    const id = typeof presetId === 'string' ? presetId.trim() : ''
    if (id === '') throw new Error('presetId 不能为空')
    const rest = state.presetTitles.filter((entry) => entry.presetId !== id)
    const value = typeof title === 'string' ? title.trim() : ''
    if (value !== '') rest.push({ presetId: id, title: value })
    return this._write({ presetTitles: rest })
  }

  /** 设置/清除某个预设的策略。policy 为 null 表示删除该条（回落默认）。
   *  prompt 仅在 exclude 时有效：非空则注入该提示词，空则不注入任何内容。 */
  async setPresetPolicy(presetId, policy, prompt) {
    const state = this._read()
    const id = typeof presetId === 'string' ? presetId.trim() : ''
    if (id === '') throw new Error('presetId 不能为空')
    const rest = state.agentPolicies.filter((entry) => entry.presetId !== id)
    if (policy === 'inherit' || policy === 'exclude') {
      const entry = { presetId: id, policy }
      if (policy === 'exclude' && typeof prompt === 'string' && prompt.trim() !== '') {
        entry.prompt = prompt
      }
      rest.push(entry)
    }
    return this._write({ agentPolicies: rest })
  }
}

for (const method of [
  'getState',
  'getPresets',
  'setPresetHidden',
  'setPresetCard',
  'setPresetOrder',
  'upsertRole',
  'removeRole',
  'restoreRole',
  'purgeRole',
  'setActiveRole',
  'setEnabled',
  'setThinkingStyle',
  'setDefaultPolicy',
  'setPresetPolicy',
  'setToolAccess',
  'setAdminPreset',
  'setView',
  'setPresetTitle',
  'setPresetCardThinking',
  'setGuideHidden',
  'setShowPresetIds',
]) {
  markRemoteMethod(PersonaManagerRuntime.prototype, method)
}

/** 生成/保留 id 的 upsert（与 tools.js 的 persona_upsert 语义一致）。 */
function upsert(roles, card) {
  if (card === null || typeof card !== 'object') throw new Error('角色卡必须是对象')
  const name = typeof card.name === 'string' ? card.name.trim() : ''
  if (name === '') throw new Error('角色名不能为空')
  const id = typeof card.id === 'string' && card.id.trim() !== ''
    ? card.id.trim()
    : (typeof card.id === 'string' && card.id === '' ? deriveId(name, roles) : deriveId(name, roles))
  const next = { ...card, id, name }
  const index = roles.findIndex((role) => role.id === id)
  if (index < 0) return [...roles, next]
  const copy = roles.slice()
  copy[index] = next
  return copy
}

function deriveId(name, roles) {
  const base = name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '') || 'role'
  if (!roles.some((role) => role.id === base)) return base
  let n = 2
  while (roles.some((role) => role.id === `${base}-${n}`)) n += 1
  return `${base}-${n}`
}

const PACKAGE = 'dsh-persona-manager'

const MEMBERS = [
  { kind: 'method', name: 'getState', signature: 'getState(): PersonaState' },
  { kind: 'method', name: 'getPresets', signature: 'getPresets(): Promise<PresetRow[]>' },
  { kind: 'method', name: 'setPresetHidden', signature: 'setPresetHidden(presetId: string, hidden: boolean): Promise<PersonaState>' },
  { kind: 'method', name: 'setPresetCard', signature: 'setPresetCard(presetId: string, card: object | null): Promise<PersonaState>' },
  { kind: 'method', name: 'setPresetOrder', signature: 'setPresetOrder(order: string[]): Promise<PersonaState>' },
  { kind: 'method', name: 'upsertRole', signature: 'upsertRole(card: RoleCard): Promise<PersonaState>' },
  { kind: 'method', name: 'removeRole', signature: 'removeRole(id: string): Promise<PersonaState>' },
  { kind: 'method', name: 'restoreRole', signature: 'restoreRole(id: string): Promise<PersonaState>' },
  { kind: 'method', name: 'purgeRole', signature: 'purgeRole(id: string): Promise<PersonaState>' },
  { kind: 'method', name: 'setActiveRole', signature: 'setActiveRole(id: string | null): Promise<PersonaState>' },
  { kind: 'method', name: 'setEnabled', signature: 'setEnabled(enabled: boolean): Promise<PersonaState>' },
  { kind: 'method', name: 'setThinkingStyle', signature: 'setThinkingStyle(style: "neutral" | "role"): Promise<PersonaState>' },
  { kind: 'method', name: 'setDefaultPolicy', signature: 'setDefaultPolicy(policy: "inherit" | "exclude"): Promise<PersonaState>' },
  { kind: 'method', name: 'setPresetPolicy', signature: 'setPresetPolicy(presetId: string, policy: "inherit" | "exclude" | null, prompt?: string): Promise<PersonaState>' },
  { kind: 'method', name: 'setToolAccess', signature: 'setToolAccess(mode: "open" | "managed"): Promise<PersonaState>' },
  { kind: 'method', name: 'setAdminPreset', signature: 'setAdminPreset(presetId: string, allowed: boolean): Promise<PersonaState>' },
  { kind: 'method', name: 'setView', signature: 'setView(view: "roles" | "presets"): Promise<PersonaState>' },
  { kind: 'method', name: 'setPresetTitle', signature: 'setPresetTitle(presetId: string, title: string): Promise<PersonaState>' },
  { kind: 'method', name: 'setPresetCardThinking', signature: 'setPresetCardThinking(presetId: string, style: "" | "neutral" | "role"): Promise<PersonaState>' },
  { kind: 'method', name: 'setGuideHidden', signature: 'setGuideHidden(hidden: boolean): Promise<PersonaState>' },
  { kind: 'method', name: 'setShowPresetIds', signature: 'setShowPresetIds(show: boolean): Promise<PersonaState>' },
]

const INVOCATIONS = [
  { id: `${PACKAGE}#personaManager/getState`, service: 'personaManager', namespace: 'personaManager', method: 'getState', invocation: { kind: 'direct' }, parameters: [], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/getPresets`, service: 'personaManager', namespace: 'personaManager', method: 'getPresets', invocation: { kind: 'direct' }, parameters: [], result: srcJsonCodec(`${PACKAGE}#PresetRows`) },
  { id: `${PACKAGE}#personaManager/setPresetHidden`, service: 'personaManager', namespace: 'personaManager', method: 'setPresetHidden', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetId`) }, { name: 'hidden', wire: 'hidden', source: 'json', codec: srcJsonCodec(`${PACKAGE}#Hidden`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setPresetCard`, service: 'personaManager', namespace: 'personaManager', method: 'setPresetCard', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetId`) }, { name: 'card', wire: 'card', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetCard`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setPresetOrder`, service: 'personaManager', namespace: 'personaManager', method: 'setPresetOrder', invocation: { kind: 'direct' }, parameters: [{ name: 'order', wire: 'order', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetOrder`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/upsertRole`, service: 'personaManager', namespace: 'personaManager', method: 'upsertRole', invocation: { kind: 'direct' }, parameters: [{ name: 'card', wire: 'card', source: 'json', codec: srcJsonCodec(`${PACKAGE}#RoleCard`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/removeRole`, service: 'personaManager', namespace: 'personaManager', method: 'removeRole', invocation: { kind: 'direct' }, parameters: [{ name: 'id', wire: 'id', source: 'json', codec: srcJsonCodec(`${PACKAGE}#RoleId`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/restoreRole`, service: 'personaManager', namespace: 'personaManager', method: 'restoreRole', invocation: { kind: 'direct' }, parameters: [{ name: 'id', wire: 'id', source: 'json', codec: srcJsonCodec(`${PACKAGE}#RoleId`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/purgeRole`, service: 'personaManager', namespace: 'personaManager', method: 'purgeRole', invocation: { kind: 'direct' }, parameters: [{ name: 'id', wire: 'id', source: 'json', codec: srcJsonCodec(`${PACKAGE}#RoleId`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setActiveRole`, service: 'personaManager', namespace: 'personaManager', method: 'setActiveRole', invocation: { kind: 'direct' }, parameters: [{ name: 'id', wire: 'id', source: 'json', codec: srcJsonCodec(`${PACKAGE}#RoleId`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setEnabled`, service: 'personaManager', namespace: 'personaManager', method: 'setEnabled', invocation: { kind: 'direct' }, parameters: [{ name: 'enabled', wire: 'enabled', source: 'json', codec: srcJsonCodec(`${PACKAGE}#Enabled`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setThinkingStyle`, service: 'personaManager', namespace: 'personaManager', method: 'setThinkingStyle', invocation: { kind: 'direct' }, parameters: [{ name: 'style', wire: 'style', source: 'json', codec: srcJsonCodec(`${PACKAGE}#ThinkingStyle`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setDefaultPolicy`, service: 'personaManager', namespace: 'personaManager', method: 'setDefaultPolicy', invocation: { kind: 'direct' }, parameters: [{ name: 'policy', wire: 'policy', source: 'json', codec: srcJsonCodec(`${PACKAGE}#Policy`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setPresetPolicy`, service: 'personaManager', namespace: 'personaManager', method: 'setPresetPolicy', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetId`) }, { name: 'policy', wire: 'policy', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PolicyNullable`) }, { name: 'prompt', wire: 'prompt', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PromptOptional`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setToolAccess`, service: 'personaManager', namespace: 'personaManager', method: 'setToolAccess', invocation: { kind: 'direct' }, parameters: [{ name: 'mode', wire: 'mode', source: 'json', codec: srcJsonCodec(`${PACKAGE}#ToolAccessMode`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setAdminPreset`, service: 'personaManager', namespace: 'personaManager', method: 'setAdminPreset', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetId`) }, { name: 'allowed', wire: 'allowed', source: 'json', codec: srcJsonCodec(`${PACKAGE}#Enabled`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setView`, service: 'personaManager', namespace: 'personaManager', method: 'setView', invocation: { kind: 'direct' }, parameters: [{ name: 'view', wire: 'view', source: 'json', codec: srcJsonCodec(`${PACKAGE}#UiView`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setPresetTitle`, service: 'personaManager', namespace: 'personaManager', method: 'setPresetTitle', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetId`) }, { name: 'title', wire: 'title', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetTitle`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setPresetCardThinking`, service: 'personaManager', namespace: 'personaManager', method: 'setPresetCardThinking', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: srcJsonCodec(`${PACKAGE}#PresetId`) }, { name: 'style', wire: 'style', source: 'json', codec: srcJsonCodec(`${PACKAGE}#CardThinking`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setGuideHidden`, service: 'personaManager', namespace: 'personaManager', method: 'setGuideHidden', invocation: { kind: 'direct' }, parameters: [{ name: 'hidden', wire: 'hidden', source: 'json', codec: srcJsonCodec(`${PACKAGE}#Enabled`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
  { id: `${PACKAGE}#personaManager/setShowPresetIds`, service: 'personaManager', namespace: 'personaManager', method: 'setShowPresetIds', invocation: { kind: 'direct' }, parameters: [{ name: 'show', wire: 'show', source: 'json', codec: srcJsonCodec(`${PACKAGE}#Enabled`) }], result: srcJsonCodec(`${PACKAGE}#PersonaState`) },
]

export const TYPERT_MANIFEST = {
  package: PACKAGE,
  face: 'host',
  schemas: [],
  model: {
    services: [
      {
        key: 'personaManager',
        exportName: 'PersonaManagerRuntime',
        description: '角色库、开关、按预设策略（设置页数据通道）。',
        tags: [],
        members: MEMBERS,
      },
    ],
    events: [],
    objects: [],
  },
  invocations: INVOCATIONS,
}
