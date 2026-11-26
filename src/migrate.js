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
