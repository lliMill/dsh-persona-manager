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
import { generateRoleId, renderPersona, isRoleDeleted } from './runtime.js'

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
      const live = state.roles.filter((role) => !isRoleDeleted(role))
      const trashed = state.roles.length - live.length
      const tail = trashed > 0 ? `\n回收站里还有 ${trashed} 张已删除的角色卡。` : ''
      if (live.length === 0) return `${head}\n角色库为空。${tail}`
      return [head, ...live.map((role) => line(role, state.activeRoleId))].join('\n') + tail
    },

    async persona_show(args) {
      const state = readState()
      const byId = typeof args?.id === 'string' && args.id !== ''
      const found = byId
        ? state.roles.find((role) => role.id === args.id) ?? null
        : state.roles.find((role) => role.id === state.activeRoleId) ?? null
      if (found !== null && isRoleDeleted(found)) {
        return `角色 ${found.id} 在回收站里（${found.deletedAt}），已删除的卡不参与注入。`
      }
      if (found === null) return byId ? `未找到角色: ${args.id}` : '当前未激活任何角色。'
      return renderPersona(found, 'neutral') || `角色「${found.name}」没有可渲染内容。`
    },

    async persona_switch(args) {
      const state = readState()
      if (!state.enabled) return '全局人格未开启。请先在设置页打开开关，再切换角色。'
      // 配置结构性损坏时，provider 已经不注入；此处同样拒绝写入，保持一致。
      const problem = stateProblem(state)
      if (problem) return `切换失败：${problem}`
      const id = args?.id === 'null' ? '' : String(args?.id ?? '')
      const target = state.roles.find((role) => role.id === id && !isRoleDeleted(role)) ?? null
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
        // 对已删除的卡执行 upsert 视为恢复，避免"改了名却还在回收站"的困惑。
        deletedAt: '',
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
      const target = state.roles.find((role) => role.id === id) ?? null
      if (target === null) return `未找到角色: ${id}`
      if (isRoleDeleted(target)) return `角色 ${id} 已经在回收站里。`
      const problem = stateProblem(state)
      if (problem) return `删除失败：${problem}`
      const deletedAt = now().toISOString()
      const roles = state.roles.map((role) => (role.id === id ? { ...role, deletedAt } : role))
      await write({ roles, ...(state.activeRoleId === id ? { activeRoleId: '' } : {}) })
      return `已把角色 ${id} 移入回收站（可在设置页恢复或彻底删除）。`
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
