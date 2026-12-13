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
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { PERSONA_ORDER, PERSONA_SECTION, PERSONA_VARIABLE, createPersonaProvider, readState, renderPersona, resolvePresetId } from './runtime.js'
import { shouldExposeTool } from './policy.js'
import { createToolHandlers } from './tools.js'
import { PersonaManagerRuntime, TYPERT_MANIFEST } from './remote.js'

export const name = 'persona-manager'
// tools 必须声明为依赖：只靠 ctx.get('tools') 时，服务尚未就绪会返回 undefined，
// 结果是插件加载成功但一个工具都没注册（隔离环境实测）。
export const inject = ['settings', 'systemPrompt', 'tools', 'typert']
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
  // 软删除时间戳（ISO）。刻意不给 default：缺省即"未删除"，
  // 否则配置编辑器会给每张卡都落一行空的 deletedAt，白白撑大 patch。
  deletedAt: z.string(),
})

const AgentPolicySchema = z.object({
  presetId: z.string().required(),
  policy: z.union(['inherit', 'exclude']).required(),
  // 只在 exclude 时有意义：prompt 作为替代人格文本，card 是预设专属角色卡（优先于 prompt）。
  // 刻意用可选而非 default('')，否则每条策略都会被补一个空 prompt，撑大配置。
  prompt: z.string(),
  card: z.any(),
  // 专属卡自己的思考风格；不设默认值表示跟随全局。
  cardThinking: z.union(['neutral', 'role']),
})

export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  thinkingStyle: z.union(['neutral', 'role']).default('neutral').volatile(),
  // 兜底策略：只影响「设置页里没有任何条目」的预设（典型场景：刚新建的 Agent）。
  // 取 inherit 的前提是新建预设以聊天类为主——这类预设本来就想要角色，漏注入会被
  // 立刻察觉；翻译类预设数量少且目的明确，手动点「不继承」的成本更低。
  defaultPolicy: z.union(['inherit', 'exclude']).default('inherit').volatile(),
  activeRoleId: z.string().default('').volatile(),
  roles: z.array(RoleCardSchema).default([]).volatile(),
  agentPolicies: z.array(AgentPolicySchema).default([]).volatile(),
  hiddenPresets: z.array(z.string()).default([]).volatile(),
  presetOrder: z.array(z.string()).default([]).volatile(),
  // 管理类工具的访问模式：
  //   open    —— 不限制，任何预设都能改角色库（默认，保持历史行为）
  //   managed —— 只有 adminPresets 里列出的预设能看到管理工具；列表为空即全部禁用。
  toolAccess: z.union(['open', 'managed']).default('open').volatile(),
  adminPresets: z.array(z.string()).default([]).volatile(),
  // 上次打开设置页时停留的视图，纯 UI 偏好，跟着配置走。
  uiView: z.union(['roles', 'presets']).default('roles').volatile(),
  // 首次使用引导是否已被收起。
  guideHidden: z.boolean().default(false).volatile(),
  // 是否在模式卡片上显示内部 id（默认藏起来，减少噪音）。
  showPresetIds: z.boolean().default(false).volatile(),
  // 用户手动指定的 Agent 显示名。稀疏存储：清空即删除条目，回落自动显示。
  presetTitles: z.array(z.object({
    presetId: z.string().required(),
    title: z.string().required(),
  })).default([]).volatile(),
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

  // 写通道：设置页与工具共用同一条 settings.update。
  const write = async (patch) => {
    await ctx.settings.update(ENTRY_ID, patch)
    return read()
  }

  // ── typert Remote（设置页数据通道） ─────────────────────────────────────
  new PersonaManagerRuntime(ctx, read, write, registry)
  ctx.effect(() => {
    const dispose = ctx.typert.register(TYPERT_MANIFEST)
    return () => {
      void dispose()
    }
  }, 'persona-manager: typert manifest')

  // 本插件自带设置页，关闭自动生成的表单
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  const provider = createPersonaProvider({
    readState: read,
    // 0.3.0 起 AssembleContext 提供 session（不再有 agent 字段）；两代都接受。
    resolvePreset: (context) => resolvePresetId({ registry: registry(), session: context?.session, agent: context?.agent }),
    render: renderPersona,
  })

  ctx.systemPrompt.variable(PERSONA_VARIABLE, provider)
  ctx.systemPrompt.section({
    name: PERSONA_SECTION,
    order: PERSONA_ORDER,
    text: `{{${PERSONA_VARIABLE}}}`,
  })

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

  // 0.3.0 起宿主移除了 register(tool, { when })，改用「每个 Agent 一份工具集」的
  // AgentToolRegistry（升级指南 v0.2.3-alpha.2/tool-registry-roots）。做法：
  //   1. 工具注册进私有 AgentToolRegistry，再 include 给 ctx.tools；
  //   2. Agent 创建时、每个模型步骤前，按当前状态 set(agent, names)。
  // 旧版 when 是“每个模型步骤求值一次”，pre-step 同步即等价语义。
  const toolRegistry = new AgentToolRegistry()
  const registeredNames = []
  for (const [toolName, meta] of Object.entries(TOOL_METADATA)) {
    const handler = handlers[toolName]
    if (typeof handler !== 'function') continue
    try {
      toolRegistry.register(
        defineTool({
          name: toolName,
          description: meta.description,
          parameters: meta.parameters,
          output: textOutput,
          execute: (args) => handler(args ?? {}),
        }),
      )
      registeredNames.push(toolName)
    } catch (error) {
      console.warn(`[persona-manager] register ${toolName} failed: ${error?.message ?? error}`)
    }
  }

  let included = false
  try {
    // 先注册再 include：名称冲突会让本插件在加载期直接失败，而不是运行期才炸。
    tools.include(toolRegistry)
    included = true
  } catch (error) {
    console.warn(`[persona-manager] include tool registry failed: ${error?.message ?? error}`)
  }

  const agents = () => {
    try {
      return ctx.get('agents')
    } catch {
      return undefined
    }
  }

  // 管理类工具只在 adminPresets 白名单内的 Agent 可见；白名单为空 = 全部禁用；
  // 身份解析失败时管理工具直接消失（fail-closed）。只读工具永远可见。
  const namesFor = (state, presetId) =>
    registeredNames.filter((toolName) => shouldExposeTool({
      toolName,
      presetId,
      adminPresets: state.adminPresets,
      toolAccess: state.toolAccess,
    }))

  const syncAgentTools = (agent) => {
    if (!included || agent === undefined || agent === null) return
    try {
      const state = read()
      const presetId = state.toolAccess === 'managed'
        ? resolvePresetId({ registry: registry(), agent })
        : ''
      toolRegistry.set(agent, namesFor(state, presetId))
    } catch {
      // 单 Agent 失败不能影响其它 Agent：失败时把工具全撤掉（fail-closed）。
      try {
        toolRegistry.set(agent, [])
      } catch {
        /* Agent 已经销毁 */
      }
    }
  }

  // Agent 创建时定初始工具集；加载前就活着的 Agent 走 agents.list()。
  ctx.on('agent/created', (payload) => {
    syncAgentTools(payload?.agent)
  })
  // 每个模型步骤前重算一次：管理员名单 / 开关改动无需重启即可生效。
  // 必须是 waterfall 形态，返回 next() 的决策，本监听器只做副作用。
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    syncAgentTools(payload?.agent)
    return decision
  })
  // 空白会话切换预设只发 session 事件，不重新创建 Agent。
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'agent-preset/selected') return
    const agent = agents()?.get?.(session?.id)
    if (agent !== undefined) syncAgentTools(agent)
  })
  for (const agent of agents()?.list?.() ?? []) syncAgentTools(agent)

  const total = Object.keys(TOOL_METADATA).length
  console.log(
    `[persona-manager] loaded (entry=${ENTRY_ID}, tools=${registeredNames.length}/${total}${registeredNames.length < total ? ' — 有工具注册失败' : ''}${included ? '' : ', registry 未挂载'})`,
  )
}
